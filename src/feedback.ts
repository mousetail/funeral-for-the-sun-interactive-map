// Reader feedback: the "suggest a fact" form at the foot of a person's facts.
// A suggestion never edits the tree directly; it is sent off to be reviewed by
// hand, so this is a one-way channel rather than a live edit.
//
// The transport is deliberately isolated behind SubmissionProvider, and the rest
// of the app only ever calls submitFactSuggestion(). Formspree is the backend
// for now; moving to another provider means writing one more factory below and
// changing the single `provider` line — no caller needs to know where these go.

export interface FactSuggestion {
  // Whether this proposes a brand-new fact or a change to an existing one.
  kind: "new" | "edit";
  personId: string;
  // The person's display name, so a reviewer can read the submission without
  // having to look the id up.
  personName: string;
  // The proposed text: the new fact, or the replacement for `originalFact`.
  fact: string;
  // The fact this suggestion would replace. Present only when kind is "edit".
  originalFact?: string;
  // The sender's name, if they chose to give one. May be empty.
  submitter: string;
}

export interface SubmissionProvider {
  submit(suggestion: FactSuggestion): Promise<void>;
}

// POST each suggestion to a Formspree endpoint as JSON. The field names must
// match the fields declared when the form was created (see the README).
function formspree(endpoint: string): SubmissionProvider {
  return {
    async submit(suggestion) {
      const subject =
        suggestion.kind === "edit"
          ? `Fact edit for ${suggestion.personName}`
          : `New fact for ${suggestion.personName}`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          _subject: subject,
          kind: suggestion.kind,
          person: suggestion.personId,
          person_name: suggestion.personName,
          fact: suggestion.fact,
          original_fact: suggestion.originalFact ?? "",
          submitter: suggestion.submitter,
        }),
      });
      if (!response.ok) {
        throw new Error("Suggestion rejected with status " + response.status);
      }
    },
  };
}

// --- Provider configuration -------------------------------------------------
//
// The Formspree endpoint for the "suggest a fact" form. To use a different
// backend instead, write another factory above and swap it in here.
const FACT_FORM_ENDPOINT = "https://formspree.io/f/xoewlzal";

const provider: SubmissionProvider = formspree(FACT_FORM_ENDPOINT);

// Send one suggestion, resolving once the backend has accepted it. Rejects on
// failure so the caller can offer a retry.
export function submitFactSuggestion(suggestion: FactSuggestion): Promise<void> {
  return provider.submit(suggestion);
}
