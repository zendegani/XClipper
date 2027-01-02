// Settings view controller: restores persisted settings into the form, wires
// every control back to storage, and owns the in-memory frontmatter-field maps
// (the one piece of settings state that doesn't live on a DOM element). The
// action flows snapshot the form via readSettingsForm(); everything else here
// is self-contained UI behavior.

import {
  loadSettings,
  saveSettings,
  DEFAULT_SETTINGS,
  type FieldMap,
  type Settings,
  type BatchFormat,
  type BatchOutput,
} from '../shared/settings';
import {
  buildFilename,
  applyTagsTemplate,
  FRONTMATTER_FIELDS_DEFAULT,
  FRONTMATTER_FIELDS_OBSIDIAN,
  DEFAULT_TAGS_TEMPLATE,
  FILENAME_PLACEHOLDERS,
} from '../shared/post-process';
import { isStatusUrl } from '../shared/x-routes';
import { resetHistory } from '../shared/export-ledger';
import { attachPlaceholderAutocomplete } from './placeholder-autocomplete';
import type { BatchEngineUi } from './batch-engine-ui';
import type { XAccess } from './x-access';
import { POPUP_EVENTS } from './events';
import type { PopupDom } from './dom';
import { SURFACE_PRIORITY, type SurfaceStack } from './surfaces';

const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

// The Off / Images / Images + video control is presentation over two stored
// booleans, not a setting of its own — see Settings.saveVideos for why the
// pair can't collapse into one key. Media implies Images: the poster is an
// image, and one control beats two.
type SaveLocal = 'off' | 'images' | 'media';

function parseSaveLocal(val: string): SaveLocal {
  if (val === 'media' || val === 'images') return val;
  return 'off';
}

const PREVIEW_SAMPLE = {
  type: 'thread' as const,
  author: { name: 'Jane Doe', handle: '@janedoe' },
  markdown: '# Jane Doe (@janedoe)\n\nThe quick brown fox jumps over the lazy dog.',
  sourceUrl: 'https://x.com/janedoe/status/1234567890',
  date: '2026-05-19T14:30:00.000Z',
  tweetId: '1234567890',
};

type BatchEngineSettingsDeps = Pick<
  BatchEngineUi,
  'updateBatchOptionsSummary' | 'updateFloodHint'
>;

export function createSettingsForm(
  dom: PopupDom,
  xAccess: XAccess,
  batchEngine: BatchEngineSettingsDeps,
  surfaces: SurfaceStack,
  signal: AbortSignal
) {
  const {
    doc,
    viewMain,
    panelSingle,
    fmtButtons,
    fmtTriggerValue,
    batchFormatSelect,
    batchMediaPermissionCard,
    batchOptsTrigger,
    batchOutputSelect,
    batchCsvLockNote,
    batchMediaMdNote,
    btnBatchMediaAllow,
    btnBatchMediaCancel,
    chkZip,
    helpDisclosureToggles,
    saveLocalField,
    saveLocalSelect,
    saveLocalSingle,
    saveLocalSingleButtons,
    saveLocalSingleCard,
    singleMediaMdNote,
    singleMediaPermissionCard,
    btnSingleMediaAllow,
    btnSingleMediaCancel,
    singleMediaReloadCard,
    btnSingleMediaReload,
    btnSingleMediaReloadDismiss,
    singleObsidianMdNote,
    chkMetadata,
    chkCloseTab,
    chkInlineCopies,
    chkShowInline,
    chkInlineStats,
    chkIncludeReposts,
    chkObsidianFriendly,
    txtObsidianVault,
    txtDownloadFolder,
    txtObsidianFolder,
    txtObsidianTags,
    txtFilenameTemplate,
    tagsPreview,
    btnTagsReset,
    tagsAutocomplete,
    tagsFieldContainer,
    filenamePreview,
    filenameAutocomplete,
    btnSettingsResetAll,
    settingsResetConfirm,
    btnSettingsResetConfirm,
    btnSettingsResetCancel,
    settingsResetStatus,
    sectionDetailsById,
    fieldCheckboxes,
    fmPickerLists,
    fmPicker,
    fmPickerSelectAllButtons,
  } = dom;

  const { hasXAccess, onXAccessChange, refreshXAccess, requestXAccess } = xAccess;
  const { updateBatchOptionsSummary, updateFloodHint } = batchEngine;

  // In-memory snapshot of field selections — the source of truth that gets
  // persisted. Checkbox `checked` state mirrors whichever mode is currently
  // visible; the other mode's choices live here so toggling Obsidian doesn't
  // lose them.
  let frontmatterFields: FieldMap = { ...DEFAULT_SETTINGS.frontmatterFields };
  let frontmatterFieldsObsidian: FieldMap = { ...DEFAULT_SETTINGS.frontmatterFieldsObsidian };

  // List of expanded section ids. Mutated by handleSectionToggle below; read
  // by persistAll. Users can open any combination with no eviction cap.
  let settingsSectionsOpen: string[] = [...DEFAULT_SETTINGS.settingsSectionsOpen];

  // Suppress the `toggle` listener while we programmatically open/close on load.
  let sectionsSyncing = false;

  // ─── Single-export format selector (md + html / json / txt / csv) ──
  // The active button (aria-checked) is the source of truth read back into the
  // persisted settings; the action flows read it the same way at click time.
  function readSingleFormat(): BatchFormat {
    const active = fmtButtons.find((b) => b.getAttribute('aria-checked') === 'true');
    return (active?.dataset.format as BatchFormat) || 'md';
  }

  function applySingleFormat(fmt: BatchFormat): void {
    let activeBtn: HTMLButtonElement | undefined;
    for (const b of fmtButtons) {
      const active = b.dataset.format === fmt;
      b.setAttribute('aria-checked', String(active));
      b.classList.toggle('active', active);
      if (active) activeBtn = b;
    }
    if (fmtTriggerValue) {
      const icon = activeBtn?.querySelector('.xc-fmt-icon');
      const ext = activeBtn?.querySelector('.xc-fmt-ext');
      if (icon && ext) {
        fmtTriggerValue.replaceChildren(icon.cloneNode(true), ext.cloneNode(true));
      } else {
        fmtTriggerValue.textContent = `.${fmt}`;
      }
    }
    syncSingleFormatDependents(fmt);
  }

  function syncSingleFormatDependents(fmt: BatchFormat): void {
    const nonMd = fmt !== 'md';
    saveLocalSingleCard?.classList.toggle('disabled', nonMd);
    if (nonMd) saveLocalSingle?.setAttribute('aria-describedby', 'single-media-md-note');
    else saveLocalSingle?.removeAttribute('aria-describedby');
    for (const btn of saveLocalSingleButtons) btn.disabled = nonMd;
    singleMediaMdNote?.classList.toggle('hidden', !nonMd);
    singleObsidianMdNote?.classList.toggle('hidden', !nonMd);
    if (nonMd) {
      singleMediaPermissionCard?.classList.add('hidden');
      singleMediaReloadCard?.classList.add('hidden');
    }
  }

  // The form as a Settings object — what persistAll saves, and what the action
  // flows hand to markdownOptions so the popup and the saved-settings paths share
  // one Settings → options mapping.
  function readSettingsForm(): Settings {
    return {
      downloadImages: readSaveLocal() !== 'off',
      saveVideos: readSaveLocal() === 'media',
      includeMetadata: chkMetadata.checked,
      closeTabAfterExport: chkCloseTab.checked,
      inlineButtonCopies: chkInlineCopies.checked,
      showInlineButton: chkShowInline.checked,
      inlineStats: chkInlineStats.checked,
      includeReposts: chkIncludeReposts.checked,
      obsidianFriendly: chkObsidianFriendly.checked,
      obsidianVault: txtObsidianVault.value.trim(),
      obsidianFolder: txtObsidianFolder.value.trim(),
      obsidianTagsTemplate: txtObsidianTags.value.trim(),
      downloadFolder: txtDownloadFolder.value.trim(),
      filenameTemplate: txtFilenameTemplate.value.trim(),
      singleFormat: readSingleFormat(),
      batchFormat: batchFormatSelect.value as BatchFormat,
      batchOutput: readBatchOutput(),
      batchZip: chkZip.checked,
      frontmatterFields,
      frontmatterFieldsObsidian,
      settingsSectionsOpen,
    };
  }

  function persistAll(): void {
    saveSettings(readSettingsForm());
  }

  // ─── Batch format + output (<select> controls in the Output section) ──

  function readBatchOutput(): BatchOutput {
    const val = batchOutputSelect.value;
    if (val === 'both' || val === 'combined') return val;
    return 'separate';
  }

  function setBatchOutput(value: BatchOutput): void {
    batchOutputSelect.value = value;
  }

  function readSaveLocal(): SaveLocal {
    return parseSaveLocal(saveLocalSelect.value);
  }

  function setSaveLocal(value: SaveLocal): void {
    saveLocalSelect.value = value;
    for (const btn of saveLocalSingleButtons) {
      const active = btn.dataset.saveLocal === value;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  // CSV is metadata-only, so a per-item CSV makes no sense — force one combined
  // file and lock the Files dropdown while CSV is selected.
  function syncOutputForFormat(): void {
    const csv = batchFormatSelect.value === 'csv';
    if (csv) setBatchOutput('combined');
    batchOutputSelect.disabled = csv;
  }

  // In Batch mode, gate the Batch local media control when a non-Markdown format
  // is active and surface the CSV single-file lock and Markdown-only media notes.
  // Export defaults and metadata live in Settings and remain
  // editable there.
  function syncBatchToggles(): void {
    const fmt = batchFormatSelect.value;
    const saveLocalDisabled = fmt !== 'md';
    saveLocalSelect.disabled = saveLocalDisabled;
    saveLocalField.classList.toggle('disabled', saveLocalDisabled);
    batchCsvLockNote?.classList.toggle('hidden', fmt !== 'csv');
    batchMediaMdNote?.classList.toggle('hidden', !saveLocalDisabled);
    if (saveLocalDisabled) batchMediaPermissionCard?.classList.add('hidden');
  }

  // Reconcile both batch-only control groups (output radios + format-gated
  // toggles) with the current format and mode. Called from mode switches,
  // settings restore, and the format <select> change.
  function syncBatchControls(): void {
    syncOutputForFormat();
    syncBatchToggles();
    // The flood hint and Options summary read the format, media, and output state this sync just settled.
    updateBatchOptionsSummary();
    updateFloodHint();
  }

  function updateInlineCopiesEnabled(): void {
    const enabled = chkShowInline.checked;
    chkInlineCopies.disabled = !enabled;
    chkInlineCopies.closest('.xc-toggle-row')?.classList.toggle('disabled', !enabled);
  }

  // ─── Collapsible settings sections (unlimited — no eviction cap) ───

  function syncSectionDom(): void {
    sectionsSyncing = true;
    for (const [id, el] of sectionDetailsById) {
      el.open = settingsSectionsOpen.includes(id);
    }
    sectionsSyncing = false;
  }

  function handleSectionToggle(id: string, opened: boolean): void {
    if (sectionsSyncing) return;
    if (opened) {
      if (!settingsSectionsOpen.includes(id)) {
        settingsSectionsOpen = [...settingsSectionsOpen, id];
      }
    } else {
      settingsSectionsOpen = settingsSectionsOpen.filter((x) => x !== id);
    }
    persistAll();
  }

  // ─── Frontmatter field picker ──────────────────────────────────────

  function syncFieldCheckboxes(): void {
    for (const cb of fieldCheckboxes) {
      const mode = cb.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
      const field = cb.dataset.field || '';
      const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
      cb.checked = map[field] !== false;
    }
  }

  function updateFieldPickerMode(): void {
    const obsidian = chkObsidianFriendly.checked;
    fmPickerLists.forEach((list) => {
      const mode = list.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
      list.hidden = (mode === 'obsidian') !== obsidian;
    });
  }

  // Grey out the whole picker when Include metadata is off — without
  // frontmatter there's nothing to filter, and a live-looking control would
  // suggest otherwise.
  function updateFieldPickerEnabled(): void {
    const enabled = chkMetadata.checked;
    const repostsOn = chkIncludeReposts.checked;
    fmPicker?.classList.toggle('disabled', !enabled);
    fieldCheckboxes.forEach((cb) => {
      const repostField = cb.dataset.field === 'reposted_by' || cb.dataset.field === 'reposted_at';
      // Grey these two while Include reposts is off. Their saved on/off stays.
      cb.disabled = !enabled || (repostField && !repostsOn);
    });
    fmPickerSelectAllButtons.forEach((btn) => {
      btn.disabled = !enabled;
    });
  }

  // ─── Filename + tags template previews ─────────────────────────────

  function updateFilenamePreview(): void {
    if (!filenamePreview) return;
    const template = txtFilenameTemplate.value.trim();
    const preview = buildFilename(PREVIEW_SAMPLE, template);
    filenamePreview.textContent = preview;
    filenamePreview.title = preview;
  }

  function isTagsFieldEnabledInPicker(): boolean {
    // The user can hide the tags YAML entry from the Obsidian-friendly mode via
    // the Frontmatter-fields picker. When hidden the tags template is irrelevant
    // so we mirror that state into the input.
    return frontmatterFieldsObsidian.tags !== false;
  }

  function updateTagsTemplateEnabled(): void {
    if (!tagsFieldContainer) return;
    const enabled =
      chkObsidianFriendly.checked && chkMetadata.checked && isTagsFieldEnabledInPicker();
    tagsFieldContainer.classList.toggle('disabled', !enabled);
    txtObsidianTags.disabled = !enabled;
    btnTagsReset.disabled = !enabled;
  }

  function dismissSettingsResetConfirm(restoreFocus: boolean): void {
    if (!settingsResetConfirm || settingsResetConfirm.classList.contains('hidden')) return;
    settingsResetConfirm.classList.add('hidden');
    if (restoreFocus) btnSettingsResetAll?.focus();
  }

  function focusActiveSaveLocalSingle(): void {
    const activeBtn = saveLocalSingleButtons.find(
      (b) => b.getAttribute('aria-pressed') === 'true'
    );
    activeBtn?.focus();
  }

  function dismissSingleMediaConsent(restoreFocus: boolean): void {
    if (!singleMediaPermissionCard || singleMediaPermissionCard.classList.contains('hidden')) {
      return;
    }
    singleMediaPermissionCard.classList.add('hidden');
    if (restoreFocus) focusActiveSaveLocalSingle();
  }

  function dismissSingleMediaReload(restoreFocus: boolean): void {
    if (!singleMediaReloadCard || singleMediaReloadCard.classList.contains('hidden')) {
      return;
    }
    singleMediaReloadCard.classList.add('hidden');
    if (restoreFocus) focusActiveSaveLocalSingle();
  }

  function dismissBatchMediaConsent(restoreFocus: boolean): void {
    if (!batchMediaPermissionCard || batchMediaPermissionCard.classList.contains('hidden')) {
      return;
    }
    batchMediaPermissionCard.classList.add('hidden');
    if (restoreFocus) {
      batchOptsTrigger?.focus();
    }
  }

  function updateTagsPreview(): void {
    if (!tagsPreview) return;
    const template = txtObsidianTags.value.trim() || DEFAULT_TAGS_TEMPLATE;
    const tags = applyTagsTemplate(template, PREVIEW_SAMPLE);
    tagsPreview.replaceChildren(
      ...tags.map((tag) => {
        const chip = doc.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = `#${tag}`;
        chip.title = `#${tag}`;
        return chip;
      })
    );
  }

  // Restores persisted settings into the form and wires every control back to
  // storage. Call once on popup mount.
  function init(): void {
    let committedSaveLocal: SaveLocal = readSaveLocal();

    surfaces.register({
      scope: 'settings',
      priority: SURFACE_PRIORITY.settingsResetConfirm,
      isOpen: () => Boolean(settingsResetConfirm && !settingsResetConfirm.classList.contains('hidden')),
      dismiss: dismissSettingsResetConfirm,
    });
    surfaces.register({
      scope: 'single',
      priority: SURFACE_PRIORITY.singleMediaConsent,
      isOpen: () =>
        Boolean(singleMediaPermissionCard && !singleMediaPermissionCard.classList.contains('hidden')),
      dismiss: dismissSingleMediaConsent,
    });
    surfaces.register({
      scope: 'single',
      priority: SURFACE_PRIORITY.singleMediaReload,
      isOpen: () =>
        Boolean(singleMediaReloadCard && !singleMediaReloadCard.classList.contains('hidden')),
      dismiss: dismissSingleMediaReload,
    });
    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchMediaConsent,
      isOpen: () =>
        Boolean(batchMediaPermissionCard && !batchMediaPermissionCard.classList.contains('hidden')),
      dismiss: dismissBatchMediaConsent,
    });

    // Restore toggle states on popup open.
    loadSettings().then((settings) => {
      if (signal.aborted) return;
      const initialSaveLocal: SaveLocal = settings.downloadImages
        ? settings.saveVideos
          ? 'media'
          : 'images'
        : 'off';
      committedSaveLocal = initialSaveLocal;
      setSaveLocal(initialSaveLocal);
      chkMetadata.checked = settings.includeMetadata;
      chkCloseTab.checked = settings.closeTabAfterExport;
      chkInlineCopies.checked = settings.inlineButtonCopies;
      chkShowInline.checked = settings.showInlineButton;
      chkInlineStats.checked = settings.inlineStats;
      chkIncludeReposts.checked = settings.includeReposts;
      chkObsidianFriendly.checked = settings.obsidianFriendly;
      txtObsidianVault.value = settings.obsidianVault;
      txtObsidianFolder.value = settings.obsidianFolder;
      txtObsidianTags.value = settings.obsidianTagsTemplate;
      txtDownloadFolder.value = settings.downloadFolder;
      txtFilenameTemplate.value = settings.filenameTemplate;
      applySingleFormat(settings.singleFormat);
      batchFormatSelect.value = settings.batchFormat;
      setBatchOutput(settings.batchOutput);
      chkZip.checked = settings.batchZip;
      syncBatchControls();
      frontmatterFields = { ...settings.frontmatterFields };
      frontmatterFieldsObsidian = { ...settings.frontmatterFieldsObsidian };
      settingsSectionsOpen = [...settings.settingsSectionsOpen];
      syncSectionDom();
      syncFieldCheckboxes();
      updateFieldPickerMode();
      updateFieldPickerEnabled();
      updateFilenamePreview();
      updateInlineCopiesEnabled();
      updateTagsTemplateEnabled();
      updateTagsPreview();
    });

    // ─── Collapsible sections ───
    sectionDetailsById.forEach((el, id) => {
      el.addEventListener('toggle', () => handleSectionToggle(id, el.open), { signal });
    });

    // ─── Frontmatter field picker ───
    fieldCheckboxes.forEach((cb) => {
      cb.addEventListener(
        'change',
        () => {
          const mode = cb.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
          const field = cb.dataset.field || '';
          if (!field) return;
          const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
          map[field] = cb.checked;
          if (mode === 'obsidian' && field === 'tags') updateTagsTemplateEnabled();
          persistAll();
        },
        { signal }
      );
    });

    fmPickerSelectAllButtons.forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const mode = btn.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
          const keys =
            mode === 'obsidian' ? FRONTMATTER_FIELDS_OBSIDIAN : FRONTMATTER_FIELDS_DEFAULT;
          const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
          for (const key of keys) map[key] = true;
          syncFieldCheckboxes();
          if (mode === 'obsidian') updateTagsTemplateEnabled();
          persistAll();
        },
        { signal }
      );
    });

    const wireAutocompleteInput = (
      input: HTMLInputElement,
      widget: ReturnType<typeof attachPlaceholderAutocomplete>,
      onInput: () => void
    ): void => {
      let blurTimer: ReturnType<typeof setTimeout> | undefined;
      const cancelBlur = (): void => {
        if (blurTimer !== undefined) {
          clearTimeout(blurTimer);
          blurTimer = undefined;
        }
      };
      signal.addEventListener('abort', cancelBlur, { once: true });
      input.addEventListener('focus', cancelBlur, { signal });
      input.addEventListener(
        'input',
        () => {
          cancelBlur();
          onInput();
          widget.handleInput();
        },
        { signal }
      );
      input.addEventListener('change', persistAll, { signal });
      input.addEventListener(
        'blur',
        () => {
          // Delay just enough to let an autocomplete click register before the popover
          // is forced shut by the blur.
          cancelBlur();
          blurTimer = setTimeout(() => {
            blurTimer = undefined;
            if (signal.aborted) return;
            widget.close();
            persistAll();
          }, 120);
        },
        { signal }
      );
    };

    // ─── Tags template: preview, autocomplete (`{` opens, filters as typed) ───
    const tagsAutocompleteWidget = attachPlaceholderAutocomplete({
      input: txtObsidianTags,
      popover: tagsAutocomplete,
      placeholders: FILENAME_PLACEHOLDERS,
      onSelect: () => {
        updateTagsPreview();
        persistAll();
      },
      signal,
    });

    wireAutocompleteInput(txtObsidianTags, tagsAutocompleteWidget, updateTagsPreview);

    btnTagsReset.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        txtObsidianTags.value = '';
        updateTagsPreview();
        tagsAutocompleteWidget.close();
        persistAll();
      },
      { signal }
    );

    // ─── Plain change/blur persistence for the remaining controls ───
    // Saving the video file needs X's own GraphQL payload — the DOM only carries
    // the poster. In both Single and Batch, selecting Media without optional X
    // access displays an inline local-first consent card; clicking Allow &
    // continue calls chrome.permissions.request() synchronously inside the click
    // handler (Firefox user-gesture compliance). Single offers an explicit Reload
    // post button instead of silently reloading the active tab (#237).
    refreshXAccess();
    onXAccessChange((granted) => {
      if (signal.aborted) return;
      if (granted) {
        singleMediaPermissionCard?.classList.add('hidden');
        batchMediaPermissionCard?.classList.add('hidden');
      }
    });

    const commitSaveLocal = (nextValue: SaveLocal): void => {
      committedSaveLocal = nextValue;
      setSaveLocal(nextValue);
      syncBatchControls();
      persistAll();
    };

    // Firefox strictly requires chrome.permissions.request() to run synchronously
    // inside the Allow & continue click handler (no await or async check before
    // it). Persist optimistically before requesting so if Firefox closes the
    // popup when showing the permission doorhanger, granting still preserves
    // Media; revert to the previous value if the user declines.
    const requestMediaPermission = (
      card: HTMLElement | null,
      onGranted?: () => void
    ): void => {
      const previous = committedSaveLocal;
      requestXAccess({
        onOptimistic: () => {
          commitSaveLocal('media');
        },
        onResult: (granted) => {
          card?.classList.add('hidden');
          if (!granted) {
            commitSaveLocal(previous);
            return;
          }
          commitSaveLocal('media');
          onGranted?.();
        },
      });
    };

    saveLocalSelect.addEventListener(
      'change',
      () => {
        const nextValue = readSaveLocal();
        if (nextValue === 'media' && !hasXAccess()) {
          setSaveLocal(committedSaveLocal);
          surfaces.dismissScope('batch', false);
          batchMediaPermissionCard?.classList.remove('hidden');
          return;
        }
        singleMediaPermissionCard?.classList.add('hidden');
        batchMediaPermissionCard?.classList.add('hidden');
        if (nextValue !== 'media') singleMediaReloadCard?.classList.add('hidden');
        commitSaveLocal(nextValue);
      },
      { signal }
    );

    btnBatchMediaAllow?.addEventListener(
      'click',
      () => {
        requestMediaPermission(batchMediaPermissionCard);
      },
      { signal }
    );

    btnBatchMediaCancel?.addEventListener(
      'click',
      () => {
        dismissBatchMediaConsent(true);
      },
      { signal }
    );

    for (const btn of saveLocalSingleButtons) {
      btn.addEventListener(
        'click',
        () => {
          const nextValue = parseSaveLocal(btn.dataset.saveLocal || 'off');
          if (nextValue === 'media' && !hasXAccess()) {
            singleMediaReloadCard?.classList.add('hidden');
            singleMediaPermissionCard?.classList.remove('hidden');
            return;
          }
          singleMediaPermissionCard?.classList.add('hidden');
          batchMediaPermissionCard?.classList.add('hidden');
          if (nextValue !== 'media') singleMediaReloadCard?.classList.add('hidden');
          commitSaveLocal(nextValue);
        },
        { signal }
      );
    }

    // Once granted on a clippable status tab, show an explicit Reload post card
    // — never call chrome.tabs.reload() silently.
    btnSingleMediaAllow?.addEventListener(
      'click',
      () => {
        requestMediaPermission(singleMediaPermissionCard, () => {
          void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
            if (
              signal.aborted ||
              !isStatusUrl(tab?.url) ||
              viewMain?.classList.contains('hidden') ||
              panelSingle?.classList.contains('hidden') ||
              readSingleFormat() !== 'md'
            ) {
              return;
            }
            if (btnSingleMediaReload) {
              btnSingleMediaReload.disabled = false;
              btnSingleMediaReload.textContent = t('single_reload_post', 'Reload post');
            }
            singleMediaReloadCard?.classList.remove('hidden');
          });
        });
      },
      { signal }
    );

    btnSingleMediaCancel?.addEventListener(
      'click',
      () => {
        dismissSingleMediaConsent(true);
      },
      { signal }
    );

    btnSingleMediaReload?.addEventListener(
      'click',
      () => {
        btnSingleMediaReload.disabled = true;
        btnSingleMediaReload.textContent = t('batch_step_reloading', 'Reloading…');
        const req = new CustomEvent(POPUP_EVENTS.singleReloadRequest, { cancelable: true });
        window.dispatchEvent(req);
        if (!req.defaultPrevented) {
          void chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
            if (signal.aborted) return;
            if (tab?.id && isStatusUrl(tab.url)) await chrome.tabs.reload(tab.id);
            if (!signal.aborted) window.dispatchEvent(new Event(POPUP_EVENTS.singleReloadDone));
          });
        }
      },
      { signal }
    );

    window.addEventListener(
      POPUP_EVENTS.singleReloadDone,
      () => {
        if (btnSingleMediaReload) {
          btnSingleMediaReload.disabled = false;
          btnSingleMediaReload.textContent = t('single_reload_post', 'Reload post');
        }
        singleMediaReloadCard?.classList.add('hidden');
      },
      { signal }
    );

    btnSingleMediaReloadDismiss?.addEventListener(
      'click',
      () => {
        dismissSingleMediaReload(true);
      },
      { signal }
    );
    chkZip.addEventListener(
      'change',
      () => {
        updateBatchOptionsSummary();
        updateFloodHint();
        persistAll();
      },
      { signal }
    );
    batchFormatSelect.addEventListener(
      'change',
      () => {
        syncBatchControls();
        persistAll();
      },
      { signal }
    );
    batchOutputSelect.addEventListener(
      'change',
      () => {
        updateFloodHint();
        persistAll();
      },
      { signal }
    );
    chkMetadata.addEventListener(
      'change',
      () => {
        // Mirror of the Obsidian-friendly → metadata rule: if metadata goes off,
        // Obsidian-friendly has nothing to reshape, so flip it off too.
        if (!chkMetadata.checked && chkObsidianFriendly.checked) {
          chkObsidianFriendly.checked = false;
          updateFieldPickerMode();
        }
        updateFieldPickerEnabled();
        updateTagsTemplateEnabled();
        persistAll();
      },
      { signal }
    );
    chkCloseTab.addEventListener('change', persistAll, { signal });
    chkInlineCopies.addEventListener('change', persistAll, { signal });
    chkShowInline.addEventListener(
      'change',
      () => {
        updateInlineCopiesEnabled();
        persistAll();
      },
      { signal }
    );
    chkInlineStats.addEventListener('change', persistAll, { signal });
    chkIncludeReposts.addEventListener(
      'change',
      () => {
        updateFieldPickerEnabled();
        persistAll();
        window.dispatchEvent(new Event(POPUP_EVENTS.repostsChanged));
      },
      { signal }
    );
    chkObsidianFriendly.addEventListener(
      'change',
      () => {
        // Obsidian-friendly only reshapes the frontmatter — turning it on while
        // Include metadata is off would leave nothing to reshape. Flip metadata on
        // alongside so the toggle does the obviously-intended thing.
        if (chkObsidianFriendly.checked && !chkMetadata.checked) {
          chkMetadata.checked = true;
          updateFieldPickerEnabled();
        }
        updateFieldPickerMode();
        updateTagsTemplateEnabled();
        persistAll();
      },
      { signal }
    );
    txtObsidianVault.addEventListener('change', persistAll, { signal });
    txtObsidianVault.addEventListener('blur', persistAll, { signal });
    txtDownloadFolder.addEventListener('change', persistAll, { signal });
    txtDownloadFolder.addEventListener('blur', persistAll, { signal });
    txtObsidianFolder.addEventListener('change', persistAll, { signal });
    txtObsidianFolder.addEventListener('blur', persistAll, { signal });
    // ─── Filename template: preview, autocomplete (`{` opens, filters as typed) ───
    const filenameAutocompleteWidget = attachPlaceholderAutocomplete({
      input: txtFilenameTemplate,
      popover: filenameAutocomplete,
      placeholders: FILENAME_PLACEHOLDERS,
      onSelect: () => {
        updateFilenamePreview();
        persistAll();
      },
      signal,
    });

    wireAutocompleteInput(txtFilenameTemplate, filenameAutocompleteWidget, updateFilenamePreview);

    // ─── Accessible inline placeholder disclosures (filename template, Obsidian tags) ───
    for (const { button, panel } of helpDisclosureToggles) {
      button.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          const willOpen = panel.hidden;
          panel.hidden = !willOpen;
          button.setAttribute('aria-expanded', String(willOpen));
        },
        { signal }
      );
    }

    // ─── Settings Export ledger: global Reset all sources ───
    btnSettingsResetAll?.addEventListener(
      'click',
      () => {
        settingsResetStatus?.classList.add('hidden');
        settingsResetConfirm?.classList.remove('hidden');
        btnSettingsResetCancel?.focus();
      },
      { signal }
    );
    btnSettingsResetCancel?.addEventListener(
      'click',
      () => {
        dismissSettingsResetConfirm(true);
      },
      { signal }
    );
    btnSettingsResetConfirm?.addEventListener(
      'click',
      () => {
        settingsResetConfirm?.classList.add('hidden');
        void (async () => {
          try {
            await resetHistory();
            if (signal.aborted) return;
            if (settingsResetStatus) {
              settingsResetStatus.textContent = t(
                'settings_reset_done',
                'All Export ledgers cleared.'
              );
              settingsResetStatus.classList.remove('hidden');
            }
            window.dispatchEvent(new Event(POPUP_EVENTS.ledgerReset));
          } catch {
            // storage failure — avoid claiming ledgers were cleared
          } finally {
            if (!signal.aborted) btnSettingsResetAll?.focus();
          }
        })();
      },
      { signal }
    );
  }

  return {
    init,
    readSingleFormat,
    applySingleFormat,
    readSettingsForm,
    persistAll,
    syncBatchControls,
  };
}

export type SettingsForm = ReturnType<typeof createSettingsForm>;
