import type { DigitalFormDocument } from "@/lib/digital-form-types";

export function hasCompletedEntry(document: DigitalFormDocument) {
  return document.annotations.some((annotation) => annotation.value.trim().length > 0);
}

export function isDigitalFormComplete(document: DigitalFormDocument) {
  return document.completed === true && hasCompletedEntry(document);
}

export function isDigitalPacketComplete(documents: DigitalFormDocument[], requiredFormKeys: string[]) {
  return requiredFormKeys.every((formKey) => {
    const document = documents.find((item) => item.formKey === formKey);
    return Boolean(document && isDigitalFormComplete(document));
  });
}

/**
 * Is this packet actually ready for the member to submit?
 *
 * A digital packet is ready when every required form is confirmed. A PAPER
 * packet is ready only once the completed form has been uploaded — the footer
 * used to read "Your packet is ready to submit." for every paper packet, even
 * an empty one with nothing attached, while `saveDigitalApplication` rejected
 * the submit with "Upload your completed paper packet before submitting it."
 * One rule for the label, the Submit button and the server action.
 */
export function isPacketReadyToSubmit(input: {
  mode: "digital" | "paper";
  documents: DigitalFormDocument[];
  requiredFormKeys: string[];
  /** A completed paper packet is already stored for this application. */
  hasPaperUpload: boolean;
}): boolean {
  if (input.mode === "paper") return input.hasPaperUpload;
  return isDigitalPacketComplete(input.documents, input.requiredFormKeys);
}
