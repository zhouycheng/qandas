---
name: qanda-miniapp-design
description: Design, implement or review the native WeChat UI in apps/miniapp for 题小搭. Use for WXML/WXSS screens, reading layouts, touch targets, gestures, component states, motion or visual verification in WeChat DevTools. Excludes React web/admin UI and API-only changes.
---

# Qanda mini program design

Read [engineering notes](../../../apps/miniapp/AGENTS.md) and the [visual specification](../../../docs/miniapp-visual-design.md). Use the current [design tokens](../../../apps/miniapp/miniprogram/utils/design-tokens.js) and the closest shared implementation. Paths in the references start at `apps/miniapp` unless stated otherwise.

Start with the student's task. Identify the primary action and what must stay visible during loading, interruption, feedback and recovery. For an existing screen, capture the affected state before editing if available. Keep review-only requests read-only. For implementation, change the smallest shared source that covers the intended screens.

Choose the references relevant to the task.

| Decision | Reference |
| --- | --- |
| Reading hierarchy, sizing, color, small screens | [Visual design](references/visual-design.md) |
| Picking a template, component or style owner | [Components](references/components.md) |
| Taps, gestures, keyboard and interrupted actions | [Interaction](references/interaction.md) |
| Whether and how to animate | [Motion](references/motion.md) |
| Touch, contrast, labels and reading sizes | [Accessibility](references/accessibility.md) |
| Finding, verifying and reporting defects | [Visual review](references/visual-review.md) |

For implementation, follow the review guide after changes. Recheck each corrected state and an adjacent state sharing its code. Report in Chinese what was observed, what changed, the checks run and any remaining device coverage gaps. Keep private content out of shared screenshots.
