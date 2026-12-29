# Find the owner before editing

Work under `miniprogram/`. Trace the rendered node through includes, imports and the active page class. Check other consumers before changing a shared rule.

| Need | Start here | Check alongside it |
| --- | --- | --- |
| New theme value | `utils/design-tokens.js` and `../scripts/generate-design-tokens.cjs` | Regenerate both page and portal themes. Inspect an isolated component too. |
| Actions and secondary screens | `styles/controls.wxss`, `styles/settings-detail.wxss`, `components/page-header` | Native button width under style v2, top capsule on resize and fixed bottom inset. |
| Questions and preview | `templates/practice-*.wxml`, `styles/practice.wxss` | Flow footer, reordered inline tools, custom split, reading workspace and layout editor each own different outer spacing. |
| Rich text and documents | `components/rich-content`, `components/document-reader` | Long code, image completion, blank focus and result disclosure. |
| Modal, answer card or message | `components/bottom-sheet`, `components/question-overview-sheet`, `components/light-toast` | Put the theme inside the portal. Block touches behind a modal. Keep a passive message transparent to touches. |

Extend the icon generator for the relevant family. Use supported local image assets or encoded SVG backgrounds. Keep web-only dependencies out of the native package.
