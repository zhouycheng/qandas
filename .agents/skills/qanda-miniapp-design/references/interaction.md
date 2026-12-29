# Follow an action through interruption

- For a row with a secondary control, tap the row, the control, their shared edge and a second time while pending. Verify exactly one intended action and a usable retry on failure.
- In practice, compare tap, vertical scroll and horizontal swipe on the same target. Swipe at a boundary must leave the session open. Confirm that only the configured feedback mode reveals an answer. Use the layout preview for isolated example answers.
- For reading, start inside the text and then on the handle. Only the latter resizes. Cancel partway, switch questions in the same passage and return after a resize. Check the final line above the panel at both drag limits.
- For input, focus mid-sentence while a timer or sync update arrives. Check the cursor, line wrap and controls above the keyboard, then dismiss it and compare the old scroll position.
- For sheets, try close, immediate reopen, page hide and back. An outgoing timer must never dismiss the new state. Verify scrolling inside the sheet leaves the underlying list still.

Keep transient touch movement in the existing WXS handlers. Route lasting state through the current page and ViewModel boundary. Preserve the scroll node, input and saved draft across partial updates.
