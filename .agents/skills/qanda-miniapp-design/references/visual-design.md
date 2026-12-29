# Reading and visual hierarchy

Use the [WeChat design guide](https://developers.weixin.qq.com/miniprogram/design/) for platform behavior. Borrow adaptable layout and safe-area guidance from [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/layout), component state distinctions from [Material](https://m3.material.io/) and spacing rhythm from [Fluent](https://fluent2.microsoft.design/layout). Project tokens resolve specific sizes, colors and type. Preserve the existing blue and white identity.

| Surface | Check at the narrowest supported width |
| --- | --- |
| Home | Preserve time-specific cover crops. Keep the next step obvious for a new student, a returning student and a student with an unfinished session. |
| Bank and collections | Keep a long subject name readable, filters reachable and the selected chapter easy to locate. Distinguish a row tap from its trailing action. |
| Practice, detail and review | Align the first line of stem, options and explanation. Compare before and after grading. Choices keep their text width and unconfirmed questions reveal no answer cues. |
| Statistics | Read the period, metric and unit together. Inspect sparse data, edges of the date axis and the guest overlay. Preserve native text sizing outside SVG. |
| Profile and settings | Align labels and actions to the same gutter. Long values wrap or truncate without moving switches, badges or the primary button off screen. |

Use `px` for type and minimum targets, existing `rpx` tokens for responsive spacing. A conversion at 375px is only a reference. Check Chinese punctuation, Latin words, formulas and horizontal code scrolling at the actual width. Preserve distinct UI, question and code fonts.
