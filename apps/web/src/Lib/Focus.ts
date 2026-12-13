/**
 * Moves focus after React has re-rendered a list, so a keyboard user is not dropped onto the page body when the
 * button they pressed moves, becomes disabled or disappears. Tries each `data-focus` key in turn and focuses the
 * first enabled match.
 */
export function focusAfterRender(...keys: readonly (string | null | undefined)[]): void {
    requestAnimationFrame(() => {
        for (const key of keys) {
            if (key === null || key === undefined) {
                continue;
            }
            const element = document.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`);
            if (element !== null && !element.matches(":disabled")) {
                element.focus();
                return;
            }
        }
    });
}
