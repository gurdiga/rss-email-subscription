import { demoCookieName, navbarCookieName } from '../api/app-cookie';
import { ApiPath, getFullApiPath } from '../domain/api-path';
import { LoadFeedDisplayNameResponseData } from '../domain/feed';
import { FeedId } from '../domain/feed-id';
import { PagePath, privatePaths } from '../domain/page-path';
import {
  ApiResponse,
  AppError,
  AuthenticatedApiResponse,
  InputError,
  isAppError,
  isInputError,
} from '../shared/api-response';
import { Err, Result, asyncAttempt, isErr, makeErr } from '../shared/lang';
import { si } from '../shared/string-utils';
import { createElement, insertAdjacentElement, querySelector } from './dom-isolation';

export interface ConfirmationLinkUrlParams {
  id: string;
  displayName: string;
  email: string;
}

export function requireQueryParams<RequiredParams>(
  paramDictionary: Record<keyof RequiredParams, string>,
  locationSearch = window.location.search
) {
  const params = {} as RequiredParams;
  const urlSearchParams = new URLSearchParams(locationSearch);

  for (const name in paramDictionary) {
    const isOptionalParam = paramDictionary[name].endsWith('?');
    const paramName = isOptionalParam ? paramDictionary[name].slice(0, -1) : paramDictionary[name];
    const element = urlSearchParams.get(paramName);

    if (!element && !isOptionalParam) {
      return makeErr(si`Query param not found by name: "${paramName}"`);
    }

    if (typeof element === 'string') {
      params[name] = element as any;
    }
  }

  return params;
}

// Confirmation links carry their secret in the fragment, which the
// browser never sends to the server, so it stays out of access logs.
export function getConfirmationSecretParams(location: Pick<Location, 'hash'> = window.location): string {
  return location.hash.slice(1);
}

export type ElementSelectors<T> = Record<keyof T, string>;

export function requireUiElements<T>(selectors: ElementSelectors<T>, querySelectorFn = querySelector): Result<T> {
  const uiElements = {} as T;

  for (const name in selectors) {
    const selector = selectors[name];
    const element = querySelectorFn(selector);

    if (!element) {
      return makeErr(si`Element not found by selector: "${selector}"`);
    }

    uiElements[name] = element as any;
  }

  return uiElements;
}

export interface UiElementFillSpec<T extends HTMLElement = HTMLElement> {
  element: T;
  propName: 'textContent' | 'className' | 'href';
  value: string;
}

export function fillUiElements(specs: UiElementFillSpec[]): Result<void> {
  for (const spec of specs) {
    if (!spec.element) {
      return makeErr(si`UiElementFillSpec element is missing in ${JSON.stringify(spec)}`);
    }

    if (!(spec.propName in spec.element)) {
      return makeErr(si`Prop "${String(spec.propName)}" does not exist on ${spec.element.tagName}`);
    }

    (spec.element as any)[spec.propName] = spec.value;
  }
}

const errorMessageSelector = '#init-error-message';

export function clearInitError() {
  const errorMessageElement = document.querySelector(errorMessageSelector);

  if (!errorMessageElement) {
    reportAppError('Called clearInitError without #init-error-message');
    return;
  }

  hideElement(errorMessageElement);
}

export function displayInitError(message: string) {
  const errorMessageElement = document.querySelector(errorMessageSelector);

  if (!errorMessageElement) {
    reportAppError(si`Element is missing: ${errorMessageSelector}`);
    return;
  }

  errorMessageElement.textContent = message;
  unhideElement(errorMessageElement);

  reportAppError(message);
}

export type AppStatusUiElements = ApiResponseUiElements & AppErrorUiElements;

export interface ApiResponseUiElements {
  apiResponseMessage: HTMLElement;
}

export const apiResponseUiElements: ElementSelectors<ApiResponseUiElements> = {
  apiResponseMessage: '#api-response-message',
};

export interface AppErrorUiElements {
  appErrorMessage: HTMLElement;
}

export interface SpinnerUiElements {
  spinner: HTMLElement;
}

export const spinnerUiElements: ElementSelectors<SpinnerUiElements> = {
  spinner: '#spinner',
};

export function displayApiResponse(apiResponse: ApiResponse, messageElement: Element): void {
  const isDanger = isInputError(apiResponse) || isAppError(apiResponse);

  messageElement.textContent = apiResponse.message;
  messageElement.classList.add('alert');
  messageElement.classList.toggle('alert-danger', isDanger);
  messageElement.classList.toggle('alert-success', !isDanger);
  messageElement.setAttribute('role', 'alert');
  unhideElement(messageElement);
}

export function displayCommunicationError(error: unknown, messageElement: Element): void {
  reportAppError(error as Error);

  messageElement.textContent = 'Failed to connect to the server. Please try again in a few moments.';
  messageElement.classList.add('alert', 'alert-danger');
  messageElement.setAttribute('role', 'alert');
  unhideElement(messageElement);
}

export function displayAppError(error: AppError, messageElement: Element): void {
  messageElement.textContent = error.message;
  messageElement.classList.add('alert', 'alert-danger');
  messageElement.setAttribute('role', 'alert');
  unhideElement(messageElement);
}

export function reportUnexpectedEmptyResponseData(path: ApiPath): void {
  reportUnexpectedApiResponse('Unexpected empty response data', path);
}

export function reportUnexpectedApiResponse(message: string, path: ApiPath): void {
  const apiPath = getFullApiPath(path);

  reportAppError(si`${message}, received from: ${apiPath}`);
}

export function reportAppError(error: Error | string): void {
  if (typeof error === 'string') {
    error = new Error(error);
  }

  // This will be handled by the global error handler defined here:
  // https://github.com/gurdiga/feedsubscription.com/commit/06e3447
  // It is thrown as a Promise rejection so that it doesn’t break the
  // execution flow.
  Promise.reject(error);
}

function assertHeader(headerName: string, expectedHeaderValue: string) {
  return (response: Response) => {
    const contentType = response.headers.get(headerName)!;

    if (contentType === expectedHeaderValue) {
      return response;
    } else {
      throw new TypeError(si`Unexpected response type: ${contentType}`);
    }
  };
}

function assertAuthorized(response: Response) {
  if (response.status === 401) {
    deleteCookieByName(navbarCookieName);

    setTimeout(() => {
      window.location.href = PagePath.userAuthentication;
    }, 2000);

    throw new Error('Session expired');
  } else {
    return response;
  }
}

export function assertFound(response: Response) {
  if (response.status === 404) {
    throw new TypeError(si`404 API endpoint not found: ${response.url}`);
  } else {
    return response;
  }
}

export enum HttpMethod {
  GET = 'GET',
  POST = 'POST',
}

export function sendApiRequest<R extends any = any>(
  relativePath: ApiPath,
  method: HttpMethod = HttpMethod.GET,
  data: Record<string, string> = {}
): Promise<AuthenticatedApiResponse<R>> {
  const urlEncodedData = new URLSearchParams(data);

  const [url, body] =
    method === HttpMethod.POST
      ? [getFullApiPath(relativePath), urlEncodedData]
      : [getFullApiPath(relativePath, data), null];

  const start = performance.now();
  const trackPerf = (x: Response) => {
    performance.measure(si`res-api${relativePath}`, { start });
    return x;
  };

  return fetch(url, { method, body })
    .then(assertFound)
    .then(assertHeader('content-type', 'application/json; charset=utf-8'))
    .then(assertAuthorized)
    .then(trackPerf)
    .then(async (r) => (await r.json()) as AuthenticatedApiResponse<R>);
}

export function onSubmit(submitButton: HTMLButtonElement, handler: (event: Event) => Promise<void>) {
  onClick(submitButton, (event: Event) => {
    event.preventDefault();
    preventDoubleClick(submitButton, async () => {
      await handler(event);
    });
  });
}

export function preventDoubleClick(button: HTMLButtonElement, f: () => Promise<void>): void {
  const initialTextContent = button.textContent;

  button.disabled = true;
  button.textContent = 'Wait…';

  f().then(() => {
    setTimeout(() => {
      button.disabled = false;
      button.textContent = initialTextContent;
    }, 500);
  });
}

export function displayValidationError<FF>(
  response: InputError | Err,
  formFields: FF,
  getOrCreateValidationMessageFn = getOrCreateValidationMessage
) {
  const field = response.field as keyof FF;
  const errorMessage = isErr(response) ? response.reason : response.message;

  if (!field) {
    reportAppError('No "field" prop in InputError from API.');
    return;
  }

  const fieldElement = formFields[field] as HTMLElement;

  if (!fieldElement) {
    reportAppError(si`Form field not found by "field" prop in InputError from API: ${String(field)}`);
    return;
  }

  fieldElement.classList.add('is-invalid');
  fieldElement.focus();

  const validationMessage = getOrCreateValidationMessageFn(fieldElement);

  validationMessage.textContent = errorMessage;
}

export function getOrCreateValidationMessage(
  fieldElement: HTMLElement,
  createElementFn = createElement,
  insertAdjacentElementFn = insertAdjacentElement
): Element {
  const isInputGroup = fieldElement.nextElementSibling?.classList.contains('input-group-text');
  const existingElement = isInputGroup
    ? fieldElement.nextElementSibling?.nextElementSibling
    : fieldElement.nextElementSibling;

  if (existingElement && existingElement.className.includes('validation-message')) {
    return existingElement;
  } else {
    const referenceElement = isInputGroup ? fieldElement.nextElementSibling! : fieldElement;
    const newElement = createElementFn('div');

    newElement.className = 'validation-message invalid-feedback';
    insertAdjacentElementFn(referenceElement, 'afterend', newElement);

    return newElement;
  }
}

export function clearValidationErrors<FF>(formFields: FF): void {
  for (const field in formFields) {
    const fieldElement = formFields[field as keyof FF] as HTMLElement;
    const isInvalid = fieldElement.classList.contains('is-invalid');

    if (!isInvalid) {
      continue;
    }

    fieldElement.classList.remove('is-invalid');

    const isInputGroup = fieldElement.nextElementSibling?.classList.contains('input-group-text');
    const errorMessageElement = isInputGroup
      ? fieldElement.nextElementSibling?.nextElementSibling
      : fieldElement.nextElementSibling;

    if (!errorMessageElement) {
      continue;
    }

    const classNames = errorMessageElement.classList;

    if (classNames.contains('validation-message') && classNames.contains('invalid-feedback')) {
      errorMessageElement.remove();
    }
  }
}

export function hideElement(...elements: Element[]): void {
  elements.forEach((x) => x.setAttribute('hidden', 'hidden'));
}

export function unhideElement(...elements: Element[]): void {
  elements.forEach((x) => x.removeAttribute('hidden'));
}

export function toggleElement(visible: boolean, ...elements: Element[]): void {
  elements.forEach((x) => toggleAttribute(x, 'hidden', !visible));
}

export function scrollIntoView(element: HTMLElement) {
  element.scrollIntoView({ behavior: 'smooth' });
}

export function scrollToTop() {
  document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
}

export function navigateTo(url: string, delay = 0): void {
  setTimeout(() => {
    location.href = url;
  }, delay);
}

export function getCookieByName(name: string, documentCookie = document.cookie): string {
  const pairs = documentCookie.split('; ');
  const pair = pairs.find((x) => x.startsWith(si`${name}=`)) || '';

  const encodedValue = pair.split('=')[1] || '';
  const value = decodeURIComponent(encodedValue);

  return value;
}

export function deleteCookieByName(name: string): void {
  document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
}

export function isAuthenticated(): boolean {
  return getCookieByName(navbarCookieName) === 'true';
}

export function isDemoAccount(): boolean {
  return privatePaths.includes(location.pathname) && getCookieByName(demoCookieName) === 'true';
}

export function onClick(element: HTMLElement, f: (event: Event) => void) {
  element.addEventListener('click', f);
}

export function onInput(element: HTMLInputElement, f: (event: Event) => void) {
  element.addEventListener('input', f);
}

export function onEscape(element: HTMLElement, f: Function) {
  element.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.code === 'Escape') {
      f();
    }
  });
}

// This function exists because I’ve seen errors like this in the wild a
// couple of times:
//
//   TypeError: x.toggleAttribute is not a function
export function toggleAttribute(element: Element, attrName: string, force?: boolean): void {
  if (force === undefined) {
    force = !element.getAttribute(attrName);
  }

  if (force) {
    element.setAttribute(attrName, '');
  } else {
    element.removeAttribute(attrName);
  }
}

// The name comes from the server rather than from the link, because
// anyone can craft a link that would show any name on our domain. When
// it can’t be loaded, as for the sample email, its line is hidden.
export async function fillFeedNameLabel(label: HTMLElement, feedId: FeedId): Promise<void> {
  const response = await loadFeedDisplayName(feedId.value);

  if (isErr(response)) {
    hideElement(label.parentElement || label);
    return;
  }

  label.textContent = response.displayName;
}

export async function loadFeedDisplayName<T = LoadFeedDisplayNameResponseData>(feedId: string): Promise<Result<T>> {
  const path = ApiPath.loadFeedDisplayName;
  const response = await asyncAttempt(() => sendApiRequest<T>(path, HttpMethod.GET, { feedId }));

  if (isErr(response)) {
    reportAppError(si`Failed to GET ${path}: ${response.reason}`);
    return makeErr(si`Failed to GET ${path}`);
  }

  if (isAppError(response) || isInputError(response)) {
    return makeErr(response.message);
  }

  return response.responseData!; // TODO: Avoid banging
}
