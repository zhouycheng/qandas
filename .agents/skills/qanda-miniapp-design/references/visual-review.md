# Visual review in WeChat

1. Run the build and checks in [the engineering notes](../../../../apps/miniapp/AGENTS.md). Record skipped compiler steps separately. Compilation alone cannot verify a tap, native keyboard or scroll position.
2. Open `apps/miniapp` in WeChat DevTools. Compare the same state before and after the change at narrow, standard and wide phone sizes when available. Use public content or an isolated test account. Keep screenshots under the ignored `apps/miniapp/.tmp-preview/` directory and exclude private information.
3. Tap the actual control and observe the result. Check the last row above the tab bar, scroll a sheet with the background stationary and repeat a tap while loading. For a catalog change, switch subjects, fold a group, search across subjects and close the configuration sheet. Verify the previous scroll position after cancelling search. Test starting a session with mocks or an isolated account to preserve a student's trial quota.
4. Check long names, mixed scripts, empty content and retry states. For reading changes, inspect all five text sizes and long material. Verify native input, gestures and safe areas on hardware when available.
5. Record the viewport, relevant interaction and expected versus observed state. Distinguish simulator taps, injected examples, automated tests and physical device coverage. Recheck fixes and one adjacent path.
