// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { disposePopupHarnesses, mountPopupHarness } from './helpers/popup-harness';

// The two repost fields stay in the picker. Include reposts off greys them.
// Include reposts on lets each one switch.

function repostBoxes(root: ParentNode): HTMLInputElement[] {
  return [
    ...root.querySelectorAll<HTMLInputElement>(
      '[data-field="reposted_by"], [data-field="reposted_at"]'
    ),
  ];
}

describe('repost frontmatter fields', () => {
  afterEach(() => {
    disposePopupHarnesses();
  });

  it('stays grey until Include reposts is on, then each field can switch', async () => {
    const { root } = await mountPopupHarness({ permissionsGranted: false });

    const box = root.querySelector<HTMLInputElement>('[data-field="reposted_by"][data-mode="default"]');
    expect(box?.checked).toBe(true);

    expect(repostBoxes(root)).toHaveLength(4);
    expect(repostBoxes(root).every((el) => el.disabled)).toBe(true);
    const author = root.querySelector<HTMLInputElement>('[data-field="author"][data-mode="default"]');
    expect(author?.disabled).toBe(false);

    const include = root.querySelector<HTMLInputElement>('#chk-include-reposts')!;
    include.checked = true;
    include.dispatchEvent(new Event('change'));
    expect(repostBoxes(root).every((el) => el.disabled)).toBe(false);

    const by = root.querySelector<HTMLInputElement>('[data-field="reposted_by"][data-mode="default"]')!;
    by.checked = false;
    by.dispatchEvent(new Event('change'));

    include.checked = false;
    include.dispatchEvent(new Event('change'));
    expect(by.disabled).toBe(true);
    expect(by.checked).toBe(false);
    const at = root.querySelector<HTMLInputElement>('[data-field="reposted_at"][data-mode="default"]')!;
    expect(at.checked).toBe(true);
    expect(at.disabled).toBe(true);
  });
});
