# Motion review

Ask what changes for the student. Repeated actions such as choosing an answer need immediate feedback. Avoid replaying a page entrance on every question, refresh or timer update.

| Event | Implementation | Verify |
| --- | --- | --- |
| Press | Existing hover classes and `--motion-press` | Immediate touch response, unchanged geometry and no scroll jitter. |
| Short visual change | `--motion-feedback` | Selected, saved and graded states remain distinguishable when motion ends. |
| Centered modal, mask or sliding panel | `--motion-enter` or `--motion-slide`, ease out | Backdrop and panel appear together, actions remain anchored. |
| Removal | `--motion-exit`, ease in | Use the same `motion.exit` in JS for delayed removal. Cancel stale callbacks on reopen and detach. |

Let the finger drive drags directly. Keep the timing of automatic advancement, toast dwell, gesture thresholds and the unread announcement separate from decorative transitions. Do not wait for animation completion to accept an answer or save a draft.
