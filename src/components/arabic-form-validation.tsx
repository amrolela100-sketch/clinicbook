'use client';
import { useEffect } from 'react';

// Browsers render their constraint-validation bubbles in the browser UI language,
// which is English for most of this audience, on an otherwise Arabic RTL page.
// The bubbles cannot be re-worded, so the `invalid` event is cancelled (that is
// what hides the bubble) and an Arabic message is rendered next to the field
// instead. Native validation still blocks the submit exactly as before.
const FALLBACK_MESSAGE = 'تحقق من هذا الحقل.';

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

let messageSeq = 0;

function isFormControl(target: EventTarget | null): target is FormControl {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  );
}

function messageFor(field: FormControl): string {
  const { validity } = field;
  if (validity.valueMissing) return 'هذا الحقل مطلوب.';
  if (validity.typeMismatch) {
    return field instanceof HTMLInputElement && field.type === 'email'
      ? 'صيغة البريد الإلكتروني غير صحيحة.'
      : 'الصيغة غير صحيحة.';
  }
  if (validity.tooShort) {
    const min = field.getAttribute('minlength');
    return min ? `أدخل ${min} أحرف على الأقل.` : 'النص أقصر من الحد المسموح.';
  }
  if (validity.tooLong) {
    const max = field.getAttribute('maxlength');
    return max ? `الحد الأقصى ${max} حرفًا.` : 'النص أطول من الحد المسموح.';
  }
  if (validity.rangeUnderflow) {
    const min = field.getAttribute('min');
    return min ? `أقل قيمة مسموحة ${min}.` : 'القيمة أقل من الحد المسموح.';
  }
  if (validity.rangeOverflow) {
    const max = field.getAttribute('max');
    return max ? `أعلى قيمة مسموحة ${max}.` : 'القيمة أعلى من الحد المسموح.';
  }
  if (validity.badInput) return 'أدخل قيمة صحيحة.';
  if (validity.patternMismatch) return 'الصيغة غير صحيحة.';
  return FALLBACK_MESSAGE;
}

function clearMessage(field: FormControl) {
  const messageId = field.dataset.arabicErrorId;
  if (!messageId) return;
  document.getElementById(messageId)?.remove();
  const previous = field.dataset.arabicErrorPreviousDescribedBy;
  if (previous) field.setAttribute('aria-describedby', previous);
  else field.removeAttribute('aria-describedby');
  field.removeAttribute('aria-invalid');
  delete field.dataset.arabicErrorId;
  delete field.dataset.arabicErrorPreviousDescribedBy;
}

function showMessage(field: FormControl) {
  clearMessage(field);
  const messageId = `field-error-${(messageSeq += 1)}`;
  const message = document.createElement('small');
  message.id = messageId;
  message.className = 'field-error';
  message.setAttribute('role', 'alert');
  message.textContent = messageFor(field);
  const container = field.closest('.field') ?? field.parentElement ?? field;
  container.append(message);
  const describedBy = field.getAttribute('aria-describedby');
  if (describedBy) field.dataset.arabicErrorPreviousDescribedBy = describedBy;
  field.setAttribute('aria-describedby', describedBy ? `${describedBy} ${messageId}` : messageId);
  field.setAttribute('aria-invalid', 'true');
  field.dataset.arabicErrorId = messageId;
}

/**
 * Replaces the browser's English validation bubbles with Arabic messages for
 * every form in the app that uses native constraint validation. Forms that
 * validate themselves (the auth forms) opt out by setting noValidate.
 */
export function useArabicFormValidation() {
  useEffect(() => {
    const onInvalid = (event: Event) => {
      if (!isFormControl(event.target)) return;
      // Cancelling `invalid` is what suppresses the browser's own bubble.
      event.preventDefault();
      showMessage(event.target);
    };
    const onEdit = (event: Event) => {
      if (isFormControl(event.target)) clearMessage(event.target);
    };
    document.addEventListener('invalid', onInvalid, true);
    document.addEventListener('input', onEdit, true);
    document.addEventListener('change', onEdit, true);
    return () => {
      document.removeEventListener('invalid', onInvalid, true);
      document.removeEventListener('input', onEdit, true);
      document.removeEventListener('change', onEdit, true);
    };
  }, []);
}
