# Shared UI boundaries

Use this check before the first edit to product UI, including visual fixes where the request names only a button, gap, or other symptom. It decides who should own the fix: the feature, an existing shared interaction, or a narrow extension to that interaction.

## Identify what owns the interaction

1. Trace the affected UI from its production entry point through the code that assembles it and the shared components it uses. Search the relevant product area for the same user task, then read the closest shipped caller and the API it uses. Check the whole interaction (for example, content, actions, navigation, and completion), not just the control that looks wrong.
2. Find the highest reusable composition whose contract matches that whole interaction. For a multi-step flow, search source for matching shared composites and inspect each plausible candidate's API, a production caller, and the relevant pointer and keyboard handlers/lifecycle before settling on leaf controls such as buttons or inputs. A search result, component name, or partial handler inspection is candidate discovery, not proof that the component is unsuitable. Reusing a shared primitive can still leave a duplicate interaction assembled locally, and a nearby style match is not a substitute for an interaction match.
3. Before any product-worktree write, state this **UI ownership checkpoint** explicitly in the task context:
   - **Interaction owner:** the composite or feature that should assemble the full flow.
   - **Evidence:** the candidate API, relevant handler/lifecycle, and a production caller, with source paths.
   - **Caller adaptation:** how the feature supplies its content, state, and callbacks through that API.
   - **Behavior deltas:** what behavior would differ from the current UI, and whether the task requires exact parity. For each material delta, trace the actual pointer or keyboard event through its handler to the state transition or callback, and verify the claim against source or a focused test; do not infer behavior from labels or component names.
   - **Capability gap:** the exact behavior no existing API can express, or "none". If the composite otherwise fits, sketch the smallest neutral callback or option that could express the gap, then evaluate it against existing and potential callers without adding feature-specific policy.
   - **Decision:** reuse the candidate, keep composition feature-local, or extend a shared API, and why.

   This is a pre-edit gate, not a retrospective note or private guess. If any plausible composite remains untraced, continue read-only exploration; do not edit product markup, styles, tests, fixtures, or shared APIs while the decision is unverified. If the interaction owner is a shared composite, implement through that caller rather than styling the local duplicate. If no composite fits, cite the source evidence and alternatives inspected before choosing local composition. Service-owned state, telemetry, or lifecycle does not rule out reuse until you have tried mapping it through the candidate callbacks. A component's current production host does not by itself restrict it to that host; verify whether the component can be instantiated and mounted in the feature's container. Distinguish a required behavior that the API cannot express from a behavior difference the shared interaction naturally introduces; use the task's acceptance criteria to decide what must be preserved. A screenshot or shared leaf control does not establish who should assemble the full interaction.
4. Distinguish the owner of the interaction from the feature's state and policy owner. A feature can retain its state, validation, persistence, and reporting while adapting its values and callbacks to a shared interaction that owns rendering, navigation, and completion mechanics.
## Choose where to fix it

| What the source shows | Where to fix it |
| --- | --- |
| Equivalent behavior is assembled locally, and an existing API can host it. | Make the feature a caller of that API. Remove the replaced UI and styling rather than matching its appearance with local overrides. |
| A shared leaf control is already used, but the complete interaction is still assembled locally. | Continue up the component hierarchy and use a matching shared composite if one exists; the leaf control alone is not evidence that the interaction is already shared. |
| The request names one control within a multi-step or composite flow. | Search for and inspect the shared interaction before changing that control's styling. A feature-specific state service does not rule out adapting the view to the shared composite. |
| The feature already uses the shared interaction, or the difference is intentional. | Correct the owner: fix wrong inputs or feature-only presentation locally; fix an incorrect shared default in the shared component. |
| Reuse is blocked by a missing capability. | Name exactly what the existing API cannot express and why its current options do not suffice. If the composite otherwise fits, evaluate the smallest neutral callback or option that could expose the behavior, checking it against existing and potential callers. Extend the shared API when that lifecycle is caller-independent and defaults remain unchanged; keep storage and feature policy at the call site. Keep composition local only when the missing behavior is genuinely feature-specific or the extension would require feature knowledge. |

## Keep policy at the call site

Shared APIs own reusable interaction mechanics. Feature-specific rules, state persistence, validation, and reporting belong in the feature, which can adapt its data and callbacks to a shared composite even when that composite was first used in another domain. Feature ownership of state alone is not a reason to rebuild the interaction locally. A shared extension should describe a caller-independent capability and preserve existing defaults, not add a feature flag or relocate feature logic. A requested feature outcome does not by itself justify a broader API; if a local refinement needs shared navigation, accessibility, or lifecycle exceptions, reconsider the composition.

## Finish and verify

When a gap can be closed safely within scope, close it and reuse the interaction rather than styling the duplicate. Otherwise state the concrete blocker and distinguish a visual mitigation from a reuse fix. After editing, trace the production caller again: verify what the API now owns and that required behavior is preserved. For a shared change, check an existing caller's defaults as well as the new use.
