/**
 * After client-side validation fails, move focus to the first invalid control
 * so keyboard and screen-reader users land on the error (WCAG 3.3.1).
 * Runs after React has rendered the aria-invalid attributes.
 */
export function focusFirstInvalid(form: HTMLFormElement | null | undefined) {
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
}
