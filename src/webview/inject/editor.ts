/**
 * AI Live Preview — Injected Editor Script
 * Vanilla JS loaded into the user's iframe page.
 * Provides element selection, style editing, text editing, undo/redo, image editing.
 */
(function () {
  'use strict';

  // ── Shared AILP UI selectors (keep in sync) ─────────────
  var AILP_SELECTORS = [
    '.ailp-overlay', '.ailp-selection-outline', '.ailp-edit-panel',
    '.ailp-text-editor', '.ailp-annotate-region', '.ailp-annotate-label',
    '.ailp-annotate-hint', '.ailp-annotate-input', '.ailp-cc-toast',
    '.ailp-present-nav', '.ailp-present-overlay'
  ];

  // ── State ──────────────────────────────────────────────
  let selectedElement: Element | null = null;
  let editHistory: Array<{
    selector: string;
    type: string;
    oldValue: unknown;
    newValue: unknown;
  }> = [];
  let editPointer = -1;
  const MAX_HISTORY = 50;
  (window as any).__AILP_EDITS__ = [];
  (window as any).__AILP_ANNOTATIONS__ = [];

  // Track original styles per element for reset
  const initialStates = new Map<string, Record<string, string>>();

  // ── Annotation/move state ─────────────────────────────
  let annotateMode: 'off' | 'annotate' | 'move' = 'off';
  let moveStep: 'source' | 'target' | 'done' = 'source';
  let drawStartX = 0;
  let drawStartY = 0;
  let drawingRegion: HTMLDivElement | null = null;
  let pendingSourceBox: { left: number; top: number; width: number; height: number } | null = null;

  // ── DOM refs ───────────────────────────────────────────
  let overlay: HTMLDivElement;
  let outline: HTMLDivElement;
  let panel: HTMLDivElement;
  let textEditor: HTMLTextAreaElement;
  let selectorDisplay: HTMLElement;
  let undoBtn: HTMLButtonElement;
  let redoBtn: HTMLButtonElement;
  let imgSection: HTMLElement;
  let imgUrlInput: HTMLInputElement;
  let resizeHandle: HTMLDivElement;

  // ── Selection helpers ──────────────────────────────────

  function getMeaningfulElement(el: Element): Element {
    let current: Element | null = el;
    while (current && current !== document.body && current !== document.documentElement) {
      const tag = current.tagName.toLowerCase();
      const meaningful = [
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'p', 'div', 'img', 'button', 'a',
        'span', 'section', 'article', 'aside',
        'header', 'footer', 'nav', 'main',
        'li', 'ul', 'ol', 'table', 'form',
        'input', 'textarea', 'select', 'label',
        'figure', 'figcaption', 'blockquote',
        'pre', 'code', 'video', 'audio', 'canvas'
      ];
      if (meaningful.includes(tag)) {
        return current;
      }
      current = current.parentElement;
    }
    return el;
  }

  function buildSelector(el: Element): string {
    if (el.id) {
      return '#' + CSS.escape(el.id);
    }
    const path: string[] = [];
    let current: Element | null = el;
    while (current && current !== document.body && current !== document.documentElement) {
      let segment = current.tagName.toLowerCase();
      if (current.id) {
        path.unshift('#' + CSS.escape(current.id));
        break;
      }
      const classes = Array.from(current.classList)
        .filter((c) => !c.startsWith('ailp-'))
        .slice(0, 2);
      if (classes.length > 0) {
        segment += '.' + classes.map((c) => CSS.escape(c)).join('.');
      } else {
        const parent = current.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(
            (s) => s.tagName === current!.tagName
          );
          if (siblings.length > 1) {
            const idx = siblings.indexOf(current) + 1;
            segment += ':nth-of-type(' + idx + ')';
          }
        }
      }
      path.unshift(segment);
      current = current.parentElement;
    }
    return path.join(' > ');
  }

  // ── Outline position update ────────────────────────────

  function updateOutline() {
    if (!selectedElement) {
      outline.style.display = 'none';
      resizeHandle.style.display = 'none';
      return;
    }
    const rect = selectedElement.getBoundingClientRect();
    outline.style.display = 'block';
    outline.style.top = rect.top + 'px';
    outline.style.left = rect.left + 'px';
    outline.style.width = rect.width + 'px';
    outline.style.height = rect.height + 'px';

    // Show resize handle for images
    if (selectedElement.tagName === 'IMG') {
      positionResizeHandle();
    } else {
      resizeHandle.style.display = 'none';
    }
  }

  function positionResizeHandle() {
    if (!selectedElement || selectedElement.tagName !== 'IMG') {
      resizeHandle.style.display = 'none';
      return;
    }
    const rect = selectedElement.getBoundingClientRect();
    resizeHandle.style.display = 'block';
    resizeHandle.style.top = (rect.bottom - 8) + 'px';
    resizeHandle.style.left = (rect.right - 8) + 'px';
  }

  // ── Image section ──────────────────────────────────────

  function updateImageSection() {
    const ctrl = document.getElementById('ailp-img-ctrl');
    if (!ctrl) return;
    if (selectedElement && selectedElement.tagName === 'IMG') {
      ctrl.style.display = 'flex';
    } else {
      ctrl.style.display = 'none';
    }
  }

  // Track whether edits have been flushed since last pushEdit
  let lastFlushCount = 0;
  // ── Edit history ───────────────────────────────────────

  function pushEdit(type: string, oldValue: unknown, newValue: unknown) {
    if (!selectedElement) return;
    const selector = buildSelector(selectedElement);

    // Coalesce consecutive edits for same selector+type (e.g. color picker drag
    // produces hundreds of intermediate values — only keep the final one).
    const editsArr = (window as any).__AILP_EDITS__ as any[];
    if (editHistory.length > 0 && editPointer >= 0) {
      const lastHistory = editHistory[editPointer];
      if (lastHistory.selector === selector && lastHistory.type === type) {
        // Update in-place: replace newValue, keep oldValue from first edit
        lastHistory.newValue = newValue;
        if (editsArr.length > 0) {
          const lastEdit = editsArr[editsArr.length - 1];
          if (lastEdit.selector === selector && lastEdit.type === type) {
            lastEdit.newValue = newValue;
            lastEdit.timestamp = Date.now();
          }
        }
        // Don't flush here — wait for panel close (deselect / element switch)
        return;
      }
    }

    // Discard any redo history
    editHistory = editHistory.slice(0, editPointer + 1);
    editHistory.push({ selector, type, oldValue, newValue });
    if (editHistory.length > MAX_HISTORY) {
      editHistory.shift();
    }
    editPointer = editHistory.length - 1;
    editsArr.push({ selector, type, oldValue, newValue, timestamp: Date.now() });
    updateUndoButtons();
    // Don't flush here — wait for panel close (deselect / element switch / finishTextEdit)
  }

  function undo() {
    if (editPointer < 0) return;
    const entry = editHistory[editPointer];
    applyEditReverse(entry);
    editPointer--;
    updateUndoButtons();
    updateFontSelect();
    notifyEdits();
  }

  function redo() {
    if (editPointer >= editHistory.length - 1) return;
    editPointer++;
    const entry = editHistory[editPointer];
    applyEditForward(entry);
    updateUndoButtons();
    updateFontSelect();
    notifyEdits();
  }

  function findEditTarget(selector: string): HTMLElement | null {
    try { return document.querySelector(selector) as HTMLElement | null; } catch { return null; }
  }

  function applyEditReverse(entry: { selector: string; type: string; oldValue: unknown }) {
    // Try to find the element by saved selector, fallback to selectedElement
    const el = findEditTarget(entry.selector) || (selectedElement as HTMLElement | null);
    if (!el) return;
    if (entry.type === 'text') {
      el.textContent = entry.oldValue as string;
    } else if (entry.type === 'image-replace') {
      el.setAttribute('src', entry.oldValue as string);
      if (el.tagName === 'IMG') (el as HTMLImageElement).src = entry.oldValue as string;
    } else {
      applyStyleEdit(el, entry.type, entry.oldValue);
    }
  }

  function applyEditForward(entry: { selector: string; type: string; newValue: unknown }) {
    const el = findEditTarget(entry.selector) || (selectedElement as HTMLElement | null);
    if (!el) return;
    if (entry.type === 'text') {
      el.textContent = entry.newValue as string;
    } else if (entry.type === 'image-replace') {
      el.setAttribute('src', entry.newValue as string);
      if (el.tagName === 'IMG') (el as HTMLImageElement).src = entry.newValue as string;
    } else {
      applyStyleEdit(el, entry.type, entry.newValue);
    }
  }

  function resetElement() {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const sel = buildSelector(el);

    // Restore from captured initial state (reliable one-shot reset)
    const state = initialStates.get(sel);
    if (state) {
      // Restore style properties
      el.style.fontSize = state['font-size'];
      el.style.fontWeight = state['font-weight'];
      el.style.color = state['color'];
      el.style.webkitTextFillColor = state['webkit-text-fill-color'];
      el.style.textAlign = state['text-align'];
      el.style.fontFamily = state['font-family'];
      // Restore text content
      if ('text-content' in state) {
        el.textContent = state['text-content'];
      }
      // Restore image src and width
      if (el.tagName === 'IMG') {
        if (state['img-src'] !== undefined) {
          el.setAttribute('src', state['img-src']);
          (el as HTMLImageElement).src = state['img-src'];
        }
        if (state['img-width']) {
          el.style.width = state['img-width'];
        } else {
          el.style.width = '';
        }
      }
    }

    // Remove all edits for this element from history and edits array
    const toRemove: number[] = [];
    for (let i = 0; i <= editPointer; i++) {
      if (editHistory[i].selector === sel) {
        toRemove.push(i);
      }
    }
    for (let i = toRemove.length - 1; i >= 0; i--) {
      editHistory.splice(toRemove[i], 1);
      editPointer--;
    }

    // Remove from __AILP_EDITS__ too
    const editsArr = (window as any).__AILP_EDITS__ as any[];
    if (editsArr) {
      for (let i = editsArr.length - 1; i >= 0; i--) {
        if (editsArr[i].selector === sel) {
          editsArr.splice(i, 1);
        }
      }
    }

    updateUndoButtons();
    updateFontSelect();
    notifyEdits();
  }

  function captureInitialState(el: HTMLElement) {
    const sel = buildSelector(el);
    if (!initialStates.has(sel)) {
      const cs = getComputedStyle(el);
      const state: Record<string, string> = {
        'font-size': cs.fontSize,
        'font-weight': cs.fontWeight,
        'color': cs.color,
        'webkit-text-fill-color': cs.webkitTextFillColor,
        'text-align': cs.textAlign,
        'font-family': cs.fontFamily,
      };
      // Save text content for non-input elements
      if (el.tagName !== 'IMG' && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') {
        state['text-content'] = el.textContent || '';
      }
      // Save image src and width
      if (el.tagName === 'IMG') {
        state['img-src'] = el.getAttribute('src') || '';
        state['img-width'] = el.style.width || '';
      }
      initialStates.set(sel, state);
    }
  }

  function applyStyleEdit(el: HTMLElement, type: string, value: unknown) {
    switch (type) {
      case 'font-size':
        el.style.fontSize = value as string;
        break;
      case 'font-weight':
        el.style.fontWeight = value as string;
        break;
      case 'color':
        el.style.color = value as string;
        el.style.webkitTextFillColor = value as string;
        break;
      case 'text-align':
        el.style.textAlign = value as string;
        break;
      case 'image-resize':
        el.style.width = value as string;
        break;
      case 'font-family':
        el.style.fontFamily = value as string;
        break;
    }
  }

  function updateUndoButtons() {
    if (undoBtn) undoBtn.disabled = editPointer < 0;
    if (redoBtn) redoBtn.disabled = editPointer >= editHistory.length - 1;
  }

  function notifyEdits() {
    lastFlushCount = (window as any).__AILP_EDITS__.length;
    notifyParent();
  }

  function flushIfDirty() {
    if ((window as any).__AILP_EDITS__.length > lastFlushCount) {
      notifyEdits();
    }
  }

  function notifyParent() {
    // Send edits via HTTP POST to bypass broken postMessage in VSCode webview
    var payload = {
      type: 'ailp-edit',
      edits: (window as any).__AILP_EDITS__,
      annotations: (window as any).__AILP_ANNOTATIONS__,
      count: (window as any).__AILP_EDITS__.length
    };
    fetch('/__ailp_edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(function() { /* ignore */ });
  }

  // ── Annotation helpers ─────────────────────────────────

  function findClosestMeaningfulSelector(el: Element): string {
    const meaningful = getMeaningfulElement(el);
    return buildSelector(meaningful);
  }

  function createRegionDiv(className: string): HTMLDivElement {
    const div = document.createElement('div');
    div.className = className;
    document.body.appendChild(div);
    return div;
  }

  function positionRegion(div: HTMLDivElement, box: { left: number; top: number; width: number; height: number }) {
    div.style.left = box.left + 'px';
    div.style.top = box.top + 'px';
    div.style.width = box.width + 'px';
    div.style.height = box.height + 'px';
  }

  function normalizedBox(x1: number, y1: number, x2: number, y2: number) {
    return {
      left: Math.min(x1, x2),
      top: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1)
    };
  }

  function showHint(text: string): HTMLDivElement {
    removeHint();
    const hint = document.createElement('div');
    hint.className = 'ailp-annotate-hint';
    hint.id = 'ailp-annotate-hint';
    hint.textContent = text;
    document.body.appendChild(hint);
    return hint;
  }

  function removeHint() {
    const existing = document.getElementById('ailp-annotate-hint');
    if (existing) existing.remove();
  }

  function truncateNote(note: string, maxLen: number = 30): string {
    return note.length > maxLen ? note.slice(0, maxLen) + '…' : note;
  }

  // ── Annotation: note input ─────────────────────────────

  function showNoteInput(
    box: { left: number; top: number; width: number; height: number },
    callback: (note: string) => void,
    defaultNote?: string
  ) {
    const input = document.createElement('textarea');
    input.className = 'ailp-annotate-input';
    input.placeholder = 'Describe what you want changed here…';
    input.value = defaultNote || '';
    // Position input near the region
    input.style.left = Math.min(box.left, window.innerWidth - 260) + 'px';
    input.style.top = Math.min(box.top + box.height + 8, window.innerHeight - 100) + 'px';
    document.body.appendChild(input);
    input.focus();

    function submit() {
      const note = input.value.trim();
      if (note) {
        input.remove();
        document.removeEventListener('mousedown', outsideClick);
        callback(note);
      }
    }

    function outsideClick(e: MouseEvent) {
      if (!input.contains(e.target as Node)) {
        submit();
      }
    }

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
      if (e.key === 'Escape') {
        input.remove();
        document.removeEventListener('mousedown', outsideClick);
        callback('');
      }
    });

    // Slight delay to avoid the mousedown that created the region
    setTimeout(() => {
      document.addEventListener('mousedown', outsideClick);
    }, 200);
  }

  // ── Annotation: create label pill ──────────────────────

  function createLabel(
    box: { left: number; top: number; width: number; height: number },
    text: string,
    extraClass: string = '',
    annotationData?: any
  ): HTMLDivElement {
    const label = document.createElement('div');
    label.className = 'ailp-annotate-label' + (extraClass ? ' ' + extraClass : '');
    label.textContent = truncateNote(text);
    label.title = text;
    label.style.left = box.left + 'px';
    label.style.top = Math.max(0, box.top - 24) + 'px';

    if (annotationData) {
      label.addEventListener('click', (e) => {
        e.stopPropagation();
        showNoteInput(box, (newNote) => {
          if (newNote) {
            annotationData.note = newNote;
            label.textContent = truncateNote(newNote);
            label.title = newNote;
            notifyParent();
          }
        }, annotationData.note);
      });

      label.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        // Delete this annotation
        const anns = (window as any).__AILP_ANNOTATIONS__;
        const idx = anns.indexOf(annotationData);
        if (idx !== -1) {
          anns.splice(idx, 1);
        }
        label.remove();
        // Find and remove the associated region div
        const regionDiv = document.getElementById('ailp-region-' + annotationData.id);
        if (regionDiv) regionDiv.remove();
        notifyParent();
      });
    }

    document.body.appendChild(label);
    return label;
  }

  // ── Annotate Mode ──────────────────────────────────────

  function enterAnnotateMode() {
    if (annotateMode !== 'off') {
      exitAllModes();
      return;
    }
    annotateMode = 'annotate';
    showHint('Draw a region on the page');
    document.body.style.cursor = 'crosshair';
    overlay.style.display = 'none';
    setupRegionDraw(onAnnotateRegion);
  }

  function onAnnotateRegion(box: { left: number; top: number; width: number; height: number }) {
    showNoteInput(box, (note) => {
      if (!note) {
        exitAllModes();
        return;
      }

      const id = 'region-' + Date.now();
      const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const selector = el ? findClosestMeaningfulSelector(el) : 'body';

      const annotation = {
        id: id,
        type: 'annotate' as const,
        anchor: { kind: 'viewport', selector: selector },
        box: box,
        note: note,
        timestamp: Date.now()
      };

      (window as any).__AILP_ANNOTATIONS__.push(annotation);

      // Create finalized region div
      const regionDiv = createRegionDiv('ailp-annotate-region finalized');
      regionDiv.id = 'ailp-region-' + id;
      positionRegion(regionDiv, box);

      // Create label
      createLabel(box, note, '', annotation);

      notifyParent();
      exitAllModes();
    });
  }

  // ── Move Mode ──────────────────────────────────────────

  function enterMoveMode() {
    if (annotateMode !== 'off') {
      exitAllModes();
      return;
    }
    annotateMode = 'move';
    moveStep = 'source';
    pendingSourceBox = null;
    showHint('Step 1/2: Draw source region (A)');
    document.body.style.cursor = 'crosshair';
    overlay.style.display = 'none';
    setupRegionDraw(onMoveRegion);
  }

  function onMoveRegion(box: { left: number; top: number; width: number; height: number }) {
    if (moveStep === 'source') {
      pendingSourceBox = box;

      // Show source region div
      const regionDiv = createRegionDiv('ailp-annotate-region source finalized');
      regionDiv.id = 'ailp-move-source';
      positionRegion(regionDiv, box);

      // Show source label
      createLabel(box, 'A — Source', 'source-label');

      // Move to target step
      moveStep = 'target';
      showHint('Step 2/2: Draw target region (B)');
      // Re-setup draw for target
      setupRegionDraw(onMoveRegion);
    } else if (moveStep === 'target') {
      const sourceBox = pendingSourceBox!;

      // Show target region div
      const targetDiv = createRegionDiv('ailp-annotate-region target finalized');
      targetDiv.id = 'ailp-move-target';
      positionRegion(targetDiv, box);

      // Show target label
      createLabel(box, 'B — Target', '');

      showNoteInput(box, (note) => {
        if (!note) {
          exitAllModes();
          return;
        }

        const id = 'move-' + Date.now();
        const sourceEl = document.elementFromPoint(
          sourceBox.left + sourceBox.width / 2,
          sourceBox.top + sourceBox.height / 2
        );
        const targetEl = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2
        );

        const moveEntry = {
          id: id,
          type: 'move' as const,
          sourceBox: sourceBox,
          targetBox: box,
          sourceAnchor: {
            kind: 'viewport',
            selector: sourceEl ? findClosestMeaningfulSelector(sourceEl) : 'body'
          },
          targetAnchor: {
            kind: 'viewport',
            selector: targetEl ? findClosestMeaningfulSelector(targetEl) : 'body'
          },
          note: note,
          timestamp: Date.now()
        };

        (window as any).__AILP_ANNOTATIONS__.push(moveEntry);

        notifyParent();
        exitAllModes();
      });
    }
  }

  // ── Region drawing mechanics ───────────────────────────

  function setupRegionDraw(callback: (box: { left: number; top: number; width: number; height: number }) => void) {
    // Remove any previous listeners by using a sentinel
    const sentinel = '__ailp_draw_active__';
    if ((document as any)[sentinel]) {
      return; // Already listening
    }
    (document as any)[sentinel] = true;

    function onMouseDown(e: MouseEvent) {
      if (annotateMode === 'off') return;
      e.preventDefault();
      drawStartX = e.clientX;
      drawStartY = e.clientY;

      drawingRegion = createRegionDiv('ailp-annotate-region');
      positionRegion(drawingRegion, { left: drawStartX, top: drawStartY, width: 0, height: 0 });
    }

    function onMouseMove(e: MouseEvent) {
      if (!drawingRegion) return;
      const box = normalizedBox(drawStartX, drawStartY, e.clientX, e.clientY);
      positionRegion(drawingRegion, box);
    }

    function onMouseUp(e: MouseEvent) {
      if (!drawingRegion) return;
      const box = normalizedBox(drawStartX, drawStartY, e.clientX, e.clientY);

      // Remove the drawing region
      drawingRegion.remove();
      drawingRegion = null;

      // Clean up listeners
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      (document as any)[sentinel] = false;

      // Ignore tiny regions (likely accidental clicks)
      if (box.width < 10 || box.height < 10) {
        return;
      }

      callback(box);
    }

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  function exitAllModes() {
    annotateMode = 'off';
    moveStep = 'source';
    pendingSourceBox = null;
    document.body.style.cursor = '';
    removeHint();

    // Clean up any lingering drawing region
    if (drawingRegion) {
      drawingRegion.remove();
      drawingRegion = null;
    }

    // Remove move-only temporary overlays (but keep finalized annotations)
    const sourceDiv = document.getElementById('ailp-move-source');
    const targetDiv = document.getElementById('ailp-move-target');
    if (sourceDiv) sourceDiv.remove();
    if (targetDiv) targetDiv.remove();
    // Remove temp labels without annotation data
    document.querySelectorAll('.ailp-annotate-label.source-label').forEach((el) => {
      // Only remove if it's a temp move label (no click-to-edit handler)
      el.remove();
    });

    // Remove sentinel
    (document as any).__ailp_draw_active__ = false;
    document.removeEventListener('mousedown', () => {});
  }

  function showCCToast(message: string) {
    const existing = document.querySelector('.ailp-cc-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'ailp-cc-toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 5000);
  }

  // ── Typography editing ─────────────────────────────────

  function changeFontSize(delta: number) {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const current = parseFloat(getComputedStyle(el).fontSize) || 16;
    const newSize = Math.max(6, current + delta);
    const oldSize = el.style.fontSize || current + 'px';
    el.style.fontSize = newSize + 'px';
    pushEdit('font-size', oldSize, newSize + 'px');
  }

  function cycleFontWeight(delta: number) {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const weights = [300, 400, 500, 600, 700, 800, 900];
    const current = parseInt(getComputedStyle(el).fontWeight) || 400;
    let idx = weights.indexOf(current);
    if (idx === -1) idx = weights.findIndex((w) => w >= current);
    if (idx === -1) idx = 2; // default to 500
    idx = (idx + delta + weights.length) % weights.length;
    const newWeight = weights[idx];
    const oldWeight = el.style.fontWeight || current + '';
    el.style.fontWeight = newWeight + '';
    pushEdit('font-weight', oldWeight, newWeight + '');
  }

  function setColor(value: string) {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const oldColor = el.style.color || getComputedStyle(el).color;
    el.style.color = value;
    // Override -webkit-text-fill-color for gradient-text elements
    el.style.webkitTextFillColor = value;
    pushEdit('color', oldColor, value);
  }

  function setAlignment(value: string) {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const oldAlign = el.style.textAlign || getComputedStyle(el).textAlign;
    el.style.textAlign = value;
    pushEdit('text-align', oldAlign, value);
  }

  // ── Font family ─────────────────────────────────────────

  function getLocalFontFamilies(): string[] {
    // Initial placeholder — will be replaced by real system fonts
    // from extension host via ailp-font-list message
    return [
      'Arial', 'Verdana', 'Segoe UI', 'Times New Roman',
      'Microsoft YaHei', 'SimSun', 'SimHei',
      'serif', 'sans-serif', 'monospace'
    ];
  }

  let fontSelect: HTMLSelectElement;

  function populateFontSelect() {
    const families = getLocalFontFamilies();
    // Keep the placeholder
    fontSelect.innerHTML = '<option value="">Font</option>';
    for (let i = 0; i < families.length; i++) {
      const opt = document.createElement('option');
      opt.value = families[i];
      opt.textContent = families[i];
      // Preview: render the font name in its own font
      opt.style.fontFamily = '"' + families[i] + '", sans-serif';
      fontSelect.appendChild(opt);
    }
  }

  function setFontFamily(value: string) {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    const oldFont = el.style.fontFamily || getComputedStyle(el).fontFamily;
    el.style.fontFamily = value;
    pushEdit('font-family', oldFont, value);
    // Update the select to show the current value
    fontSelect.value = value;
  }

  function updateFontSelect() {
    if (!selectedElement) {
      fontSelect.value = '';
      return;
    }
    const el = selectedElement as HTMLElement;
    const current = getComputedStyle(el).fontFamily;
    // fontFamily can be a list like '"Segoe UI", Roboto, sans-serif'
    // Try to find the first match in our dropdown
    const parts = current.split(',').map(function (s) {
      return s.replace(/['"]/g, '').trim();
    });
    var matched = false;
    for (var i = 0; i < parts.length; i++) {
      if (fontSelect.querySelector('option[value="' + CSS.escape(parts[i]) + '"]')) {
        fontSelect.value = parts[i];
        matched = true;
        break;
      }
    }
    if (!matched) {
      fontSelect.value = '';
    }
  }

  // ── Image editing ──────────────────────────────────────

  function replaceImage() {
    if (!selectedElement || selectedElement.tagName !== 'IMG') return;
    window.parent.postMessage({ type: 'ailp-request-file-pick' }, '*');
  }

  function applyImageUrl() {
    if (!selectedElement || selectedElement.tagName !== 'IMG') return;
    const img = selectedElement as HTMLImageElement;
    const newSrc = imgUrlInput.value.trim();
    if (!newSrc) return;
    const oldSrc = img.getAttribute('src') || '';
    if (newSrc !== oldSrc) {
      img.setAttribute('src', newSrc);
      img.src = newSrc;
      pushEdit('image-replace', oldSrc, newSrc);
    }
  }

  function changeImageWidth(factor: number) {
    if (!selectedElement || selectedElement.tagName !== 'IMG') return;
    const img = selectedElement as HTMLImageElement;
    const currentWidth = img.width || img.getBoundingClientRect().width;
    const newWidth = Math.max(20, Math.round(currentWidth * factor));
    const oldWidth = img.getAttribute('width') || img.style.width || currentWidth + 'px';
    img.style.width = newWidth + 'px';
    pushEdit('image-resize', oldWidth, newWidth + 'px');
  }

  // ── Inline text editing ────────────────────────────────

  function startTextEdit() {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    if (el.contentEditable === 'true') return;

    (window as any).__AILP_EDIT_BEFORE__ = el.textContent || '';
    (window as any).__AILP_EDITING__ = true;

    el.contentEditable = 'true';
    el.focus();
    // Select all text for easy replacement
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    // Blur = finish editing (click elsewhere)
    el.addEventListener('blur', onEditBlur, { once: true });
  }

  function onEditBlur() {
    setTimeout(finishTextEdit, 100);
  }

  function finishTextEdit() {
    if (!selectedElement) return;
    const el = selectedElement as HTMLElement;
    if (el.contentEditable !== 'true') return;

    el.contentEditable = 'false';
    (window as any).__AILP_EDITING__ = false;
    const newText = el.textContent || '';
    const oldText = (window as any).__AILP_EDIT_BEFORE__ || '';
    if (newText !== oldText) {
      pushEdit('text', oldText, newText);
      // Text edit is a discrete action — flush immediately
      notifyEdits();
    }
  }

  // ── Panel UI ───────────────────────────────────────────

  function positionToolbar(el: Element) {
    const rect = el.getBoundingClientRect();
    const tbW = panel.offsetWidth || 400;
    const tbH = panel.offsetHeight || 36;
    const gap = 8;

    // Try right of element first, then below, then above
    let left = rect.right + gap;
    let top = rect.top;

    // If doesn't fit on right, try below
    if (left + tbW > window.innerWidth - 8) {
      left = Math.max(8, rect.left + (rect.width - tbW) / 2);
      top = rect.bottom + gap;
      // If doesn't fit below, try above
      if (top + tbH > window.innerHeight - 8) {
        top = rect.top - tbH - gap;
      }
    }

    // Clamp to viewport
    left = Math.max(8, Math.min(left, window.innerWidth - tbW - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - tbH - 8));

    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.bottom = 'auto';
    panel.style.transform = 'none';
  }

  function showPanel() {
    panel.style.display = 'flex';
    if (selectedElement) {
      selectorDisplay.textContent = buildSelector(selectedElement);
      positionToolbar(selectedElement);
      updateFontSelect();
    }
  }

  function showPanelHover(el: Element) {
    panel.style.display = 'flex';
    panel.style.opacity = '0.85';
    selectorDisplay.textContent = buildSelector(el);
    positionToolbar(el);
    updateFontSelect();
  }

  function hidePanel() {
    panel.style.display = 'none';
    panel.style.opacity = '';
  }

  function togglePanel() {
    if (panel.style.display === 'none') {
      showPanel();
    } else {
      hidePanel();
    }
  }

  function enterSelectMode() {
    overlay.style.display = 'block';
    document.body.style.cursor = 'crosshair';
    // Hover preview: show outline on mousemove
    overlay.addEventListener('mousemove', onSelectHover);
    overlay.addEventListener('mouseleave', onSelectLeave);
  }

  function onSelectHover(e: MouseEvent) {
    // Don't move outline when element is locked
    if (selectedElement) return;
    overlay.style.pointerEvents = 'none';
    const target = document.elementFromPoint(e.clientX, e.clientY);
    overlay.style.pointerEvents = 'auto';
    if (!target) return;
    const el = target.tagName === 'IMG' ? target : getMeaningfulElement(target);
    const rect = el.getBoundingClientRect();
    outline.style.display = 'block';
    outline.style.top = rect.top + 'px';
    outline.style.left = rect.left + 'px';
    outline.style.width = rect.width + 'px';
    outline.style.height = rect.height + 'px';
    // Show floating toolbar on hover (only if not locked)
    if (!selectedElement) {
      showPanelHover(el);
    }
  }

  function onSelectLeave() {
    if (!selectedElement) {
      outline.style.display = 'none';
      hidePanel();
    }
  }

  function exitSelectMode() {
    overlay.style.display = 'none';
    document.body.style.cursor = '';
    overlay.removeEventListener('mousemove', onSelectHover);
    overlay.removeEventListener('mouseleave', onSelectLeave);
  }

  function deselect() {
    // Flush accumulated panel edits before closing (only if new edits exist)
    flushIfDirty();
    selectedElement = null;
    outline.style.display = 'none';
    hidePanel();
    exitSelectMode();
    if (selectorDisplay) selectorDisplay.textContent = 'nothing selected';
    updateImageSection();
  }

  // ── UI Creation ────────────────────────────────────────

  function createUI() {
    // Overlay
    overlay = document.createElement('div');
    overlay.className = 'ailp-overlay';
    overlay.style.display = 'none';
    overlay.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      // If currently editing text, finish that first
      if ((window as any).__AILP_EDITING__) {
        finishTextEdit();
        return;
      }

      overlay.style.pointerEvents = 'none';
      const target = document.elementFromPoint(e.clientX, e.clientY);
      overlay.style.pointerEvents = 'auto';
      if (!target) return;

      const clickedEl = target.tagName === 'IMG' ? target : getMeaningfulElement(target);

      // Toggle: click same element → deselect
      if (selectedElement === clickedEl) {
        deselect();
        return;
      }

      // Switching to a different element — flush edits for previous element first
      flushIfDirty();

      selectedElement = clickedEl;
      captureInitialState(clickedEl as HTMLElement);
      updateOutline();
      showPanel();
      panel.style.opacity = '';  // solid when locked
      selectorDisplay.textContent = buildSelector(selectedElement);
      updateImageSection();
      // Keep overlay visible so user can click to select another element
    });
    // Double-click on overlay → direct text editing
    overlay.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      overlay.style.pointerEvents = 'none';
      const target = document.elementFromPoint(e.clientX, e.clientY);
      overlay.style.pointerEvents = 'auto';
      if (!target) return;
      const el = target.tagName === 'IMG' ? target : getMeaningfulElement(target);
      // Lock element if not already selected
      if (selectedElement !== el) {
        selectedElement = el;
        captureInitialState(el as HTMLElement);
        updateOutline();
        showPanel();
        panel.style.opacity = '';
        selectorDisplay.textContent = buildSelector(selectedElement);
        updateImageSection();
      }
      // Start inline text editing
      startTextEdit();
    });

    document.body.appendChild(overlay);

    // Outline
    outline = document.createElement('div');
    outline.className = 'ailp-selection-outline';
    outline.style.display = 'none';
    document.body.appendChild(outline);

    // Image resize handle
    resizeHandle = document.createElement('div');
    resizeHandle.className = 'ailp-resize-handle';
    resizeHandle.style.display = 'none';
    resizeHandle.title = 'Drag to resize';
    let resizeDragging = false;
    let resizeStartX = 0;
    let resizeStartY = 0;
    let resizeStartW = 0;
    let resizeStartH = 0;

    resizeHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selectedElement || selectedElement.tagName !== 'IMG') return;
      resizeDragging = true;
      resizeStartX = e.clientX;
      resizeStartY = e.clientY;
      const img = selectedElement as HTMLImageElement;
      resizeStartW = img.getBoundingClientRect().width;
      resizeStartH = img.getBoundingClientRect().height;
    });

    document.addEventListener('mousemove', (e) => {
      if (!resizeDragging || !selectedElement || selectedElement.tagName !== 'IMG') return;
      const img = selectedElement as HTMLImageElement;
      const dx = e.clientX - resizeStartX;
      const dy = e.clientY - resizeStartY;
      const ratio = resizeStartW / (resizeStartH || 1);
      const newW = Math.max(40, resizeStartW + dx);
      const newH = newW / ratio;
      img.style.width = newW + 'px';
      img.style.height = 'auto';
      updateOutline();
      positionResizeHandle();
    });

    document.addEventListener('mouseup', () => {
      if (resizeDragging && selectedElement && selectedElement.tagName === 'IMG') {
        const img = selectedElement as HTMLImageElement;
        const newW = img.style.width;
        pushEdit('image-resize', resizeStartW + 'px', newW);
      }
      resizeDragging = false;
    });

    document.body.appendChild(resizeHandle);

    // Panel
    panel = document.createElement('div');
    panel.className = 'ailp-edit-panel';
    panel.style.display = 'none';
    panel.innerHTML = `
      <span class="ailp-tb-tag" id="ailp-selector-display">hover an element</span>
      <div class="ailp-tb-sep"></div>
      <button class="ailp-tb-btn" id="ailp-font-minus" title="Smaller text">A−</button>
      <button class="ailp-tb-btn" id="ailp-font-plus" title="Larger text">A+</button>
      <button class="ailp-tb-btn" id="ailp-weight-minus" title="Lighter">B−</button>
      <button class="ailp-tb-btn" id="ailp-weight-plus" title="Bolder">B+</button>
      <input type="color" class="ailp-tb-color" id="ailp-color-picker" title="Text color" value="#cccccc">
      <select class="ailp-tb-font-select" id="ailp-font-family" title="Font family"><option value="">Font</option></select>
      <div class="ailp-tb-sep"></div>
      <button class="ailp-tb-btn" id="ailp-align-left" title="Align left">L</button>
      <button class="ailp-tb-btn" id="ailp-align-center" title="Center">C</button>
      <button class="ailp-tb-btn" id="ailp-align-right" title="Right">R</button>
      <div class="ailp-tb-sep"></div>
      <button class="ailp-tb-btn" id="ailp-edit-text" title="Edit text content">✏️</button>
      <button class="ailp-tb-btn" id="ailp-undo" title="Undo" disabled>↩</button>
      <button class="ailp-tb-btn" id="ailp-redo" title="Redo" disabled>↪</button>
      <button class="ailp-tb-btn" id="ailp-reset" title="Reset all changes to this element">↺</button>
      <span id="ailp-img-ctrl" style="display:none;display:flex;align-items:center;gap:4px;">
        <div class="ailp-tb-sep"></div>
        <button class="ailp-tb-btn" id="ailp-img-replace" title="Replace image">🖼️</button>
        <button class="ailp-tb-btn" id="ailp-img-size-minus" title="Smaller">⊖</button>
        <button class="ailp-tb-btn" id="ailp-img-size-plus" title="Larger">⊕</button>
      </span>
      <button class="ailp-tb-btn ailp-tb-close" id="ailp-panel-close" title="Deselect">&times;</button>
    `;
    document.body.appendChild(panel);

    // Text editor
    textEditor = document.createElement('textarea');
    textEditor.className = 'ailp-text-editor';
    textEditor.style.display = 'none';
    textEditor.addEventListener('blur', () => {
      setTimeout(finishTextEdit, 150);
    });
    textEditor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finishTextEdit();
      }
      if (e.key === 'Escape') {
        textEditor.style.display = 'none';
      }
    });
    document.body.appendChild(textEditor);

    // Cache refs
    selectorDisplay = document.getElementById('ailp-selector-display')!;
    imgSection = document.getElementById('ailp-img-section') || document.createElement('div');
    imgUrlInput = document.getElementById('ailp-img-url') as HTMLInputElement || document.createElement('input') as any;
    fontSelect = document.getElementById('ailp-font-family') as HTMLSelectElement;

    // Populate font dropdown with system fonts
    populateFontSelect();

    // Request system fonts from extension host
    window.parent.postMessage({ type: 'ailp-request-fonts' }, '*');

    // Wire panel buttons
    document.getElementById('ailp-panel-close')!.addEventListener('click', () => {
      deselect();
    });
    document.getElementById('ailp-font-minus')!.addEventListener('click', () => changeFontSize(-2));
    document.getElementById('ailp-font-plus')!.addEventListener('click', () => changeFontSize(2));
    document.getElementById('ailp-weight-minus')!.addEventListener('click', () => cycleFontWeight(-1));
    document.getElementById('ailp-weight-plus')!.addEventListener('click', () => cycleFontWeight(1));
    document.getElementById('ailp-color-picker')!.addEventListener('input', (e) => {
      setColor((e.target as HTMLInputElement).value);
    });
    fontSelect.addEventListener('change', function (this: HTMLSelectElement) {
      if (this.value) setFontFamily(this.value);
    });
    document.getElementById('ailp-align-left')!.addEventListener('click', () => setAlignment('left'));
    document.getElementById('ailp-align-center')!.addEventListener('click', () => setAlignment('center'));
    document.getElementById('ailp-align-right')!.addEventListener('click', () => setAlignment('right'));
    document.getElementById('ailp-edit-text')!.addEventListener('click', () => startTextEdit());
    document.getElementById('ailp-reset')!.addEventListener('click', () => resetElement());
    // Image controls
    document.getElementById('ailp-img-replace')!.addEventListener('click', replaceImage);
    document.getElementById('ailp-img-size-plus')!.addEventListener('click', () => changeImageWidth(1.2));
    document.getElementById('ailp-img-size-minus')!.addEventListener('click', () => changeImageWidth(0.8));
    undoBtn = document.getElementById('ailp-undo') as HTMLButtonElement;
    redoBtn = document.getElementById('ailp-redo') as HTMLButtonElement;
    undoBtn.addEventListener('click', undo);
    redoBtn.addEventListener('click', redo);

  }

  // ── Global keyboard shortcuts ──────────────────────────

  function setupKeyboard() {
    document.addEventListener('keydown', (e) => {
      // F6: Enter selection mode
      if (e.key === 'F6') {
        e.preventDefault();
        enterSelectMode();
        return;
      }

      // F7: Increase font size
      if (e.key === 'F7') {
        e.preventDefault();
        if (!selectedElement) {
          enterSelectMode();
          return;
        }
        changeFontSize(2);
        return;
      }

      // F8: Decrease font size
      if (e.key === 'F8') {
        e.preventDefault();
        if (!selectedElement) {
          enterSelectMode();
          return;
        }
        changeFontSize(-2);
        return;
      }

      // F12: Toggle panel
      if (e.key === 'F12') {
        e.preventDefault();
        if (!selectedElement) {
          enterSelectMode();
          return;
        }
        togglePanel();
        return;
      }

      // F13: Annotate mode
      if (e.key === 'F13') {
        e.preventDefault();
        enterAnnotateMode();
        return;
      }

      // F14: Move mode
      if (e.key === 'F14') {
        e.preventDefault();
        enterMoveMode();
        return;
      }

      // Escape: Cancel edit / Deselect
      if (e.key === 'Escape') {
        // If currently editing text, revert and cancel
        if ((window as any).__AILP_EDITING__ && selectedElement) {
          const el = selectedElement as HTMLElement;
          el.textContent = (window as any).__AILP_EDIT_BEFORE__ || '';
          el.contentEditable = 'false';
          (window as any).__AILP_EDITING__ = false;
          return;
        }
        deselect();
        return;
      }

      // Ctrl+Z: Undo
      if (e.ctrlKey && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }

      // Ctrl+Shift+Z: Redo
      if (e.ctrlKey && e.key === 'Z') {
        e.preventDefault();
        redo();
        return;
      }
    });

    // Update outline on scroll/resize
    window.addEventListener('scroll', updateOutline, { passive: true });
    window.addEventListener('resize', updateOutline, { passive: true });
  }

  // ── Communication with parent webview ──────────────────

  function setupCommunication() {
    window.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg || msg.type !== 'ailp-command') return;

      switch (msg.command) {
        case 'select':
          enterSelectMode();
          break;
        case 'text':
          startTextEdit();
          break;
        case 'font-plus':
          changeFontSize(2);
          break;
        case 'font-minus':
          changeFontSize(-2);
          break;
        case 'weight-plus':
          cycleFontWeight(1);
          break;
        case 'weight-minus':
          cycleFontWeight(-1);
          break;
        case 'undo':
          undo();
          break;
        case 'redo':
          redo();
          break;
        case 'toggle-panel':
          togglePanel();
          break;
        case 'deselect':
          deselect();
          break;
        case 'annotate':
          enterAnnotateMode();
          break;
        case 'move':
          enterMoveMode();
          break;
        case 'show-cc-toast':
          showCCToast(msg.message || 'CC modified files');
          break;
        case 'present':
          enterPresentMode();
          break;
      }
    });

    // Listen for file-picked responses from parent webview
    window.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'ailp-file-picked') {
        if (selectedElement && selectedElement.tagName === 'IMG' && msg.filePath) {
          const img = selectedElement as HTMLImageElement;
          const oldSrc = img.getAttribute('src') || '';
          img.setAttribute('src', msg.filePath);
          img.src = msg.filePath;
          imgUrlInput.value = msg.filePath;
          pushEdit('image-replace', oldSrc, msg.filePath);
        }
      }
      // Receive system font list from extension host
      if (msg.type === 'ailp-font-list' && Array.isArray(msg.fonts) && msg.fonts.length > 0) {
        var currentVal = fontSelect.value;
        fontSelect.innerHTML = '<option value="">Font</option>';
        for (var fi = 0; fi < msg.fonts.length; fi++) {
          var opt = document.createElement('option');
          opt.value = msg.fonts[fi];
          opt.textContent = msg.fonts[fi];
          opt.style.fontFamily = '"' + msg.fonts[fi] + '", sans-serif';
          fontSelect.appendChild(opt);
        }
        if (currentVal) fontSelect.value = currentVal;
      }
    });
  }

  // ── Presentation Mode ─────────────────────────────────

  let presentMode = false;
  let presentSlides: Element[] = [];
  let presentIndex = 0;
  let presentNavBar: HTMLElement | null = null;
  let presentCounter: HTMLElement | null = null;
  let presentHideTimer: ReturnType<typeof setTimeout> | null = null;

  function enterPresentMode() {
    if (presentMode) return;
    presentMode = true;

    // Find slides: <section>, .slide, [data-slide], or body
    presentSlides = Array.from(document.querySelectorAll('section, [data-slide], .slide'));
    if (presentSlides.length === 0) {
      presentSlides = [document.body];
    }
    presentIndex = 0;

    // Hide editor UI
    if (overlay) overlay.style.display = 'none';
    if (outline) outline.style.display = 'none';
    if (panel) panel.style.display = 'none';
    if (textEditor) textEditor.style.display = 'none';

    // Remove annotation overlays and hints
    document.querySelectorAll(
      '.ailp-annotate-region, .ailp-annotate-label, .ailp-annotate-hint, .ailp-annotate-input, .ailp-cc-toast'
    ).forEach(function (el) { el.remove(); });

    // Exit annotate/move modes
    exitAllModes();

    // Notify parent webview to enter fullscreen layout
    window.parent.postMessage({ type: 'ailp-present-enter' }, '*');

    createPresentUI();
    navigateToSlide(0);

    document.addEventListener('keydown', onPresentKeydown);
    document.addEventListener('mousemove', onPresentMouseMove);
  }

  function exitPresentMode() {
    if (!presentMode) return;
    presentMode = false;
    presentSlides = [];
    presentIndex = 0;

    if (presentNavBar) { presentNavBar.remove(); presentNavBar = null; }
    presentCounter = null;

    if (presentHideTimer) { clearTimeout(presentHideTimer); presentHideTimer = null; }

    // Notify parent webview to restore normal layout
    window.parent.postMessage({ type: 'ailp-present-exit' }, '*');

    document.removeEventListener('keydown', onPresentKeydown);
    document.removeEventListener('mousemove', onPresentMouseMove);

    // Remove slide outlines
    document.querySelectorAll('[data-ailp-present-slide]').forEach(function (el) {
      if (el instanceof HTMLElement) el.style.outline = '';
    });
  }

  function createPresentUI() {
    presentNavBar = document.createElement('div');
    presentNavBar.className = 'ailp-present-nav';
    presentNavBar.innerHTML =
      '<button class="ailp-present-btn" id="ailp-present-prev" title="Previous (Left Arrow)">&#9664;</button>' +
      '<span class="ailp-present-counter" id="ailp-present-counter">1 / ' + presentSlides.length + '</span>' +
      '<button class="ailp-present-btn" id="ailp-present-next" title="Next (Right Arrow)">&#9654;</button>' +
      '<button class="ailp-present-btn ailp-present-close" id="ailp-present-close" title="Exit (ESC)">&times;</button>';
    document.body.appendChild(presentNavBar);

    presentCounter = document.getElementById('ailp-present-counter');

    document.getElementById('ailp-present-prev')!.addEventListener('click', function () {
      navigateToSlide(presentIndex - 1);
    });
    document.getElementById('ailp-present-next')!.addEventListener('click', function () {
      navigateToSlide(presentIndex + 1);
    });
    document.getElementById('ailp-present-close')!.addEventListener('click', exitPresentMode);
  }

  function navigateToSlide(index: number) {
    if (index < 0 || index >= presentSlides.length) return;
    presentIndex = index;

    const slide = presentSlides[index];
    slide.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (presentCounter) {
      presentCounter.textContent = (index + 1) + ' / ' + presentSlides.length;
    }

    presentSlides.forEach(function (s) {
      if (s instanceof HTMLElement) {
        s.style.outline = '';
        s.style.outlineOffset = '';
      }
    });
    if (slide instanceof HTMLElement) {
      slide.style.outline = '2px solid rgba(0,120,215,0.4)';
      slide.style.outlineOffset = '-2px';
    }
  }

  function onPresentKeydown(e: KeyboardEvent) {
    switch (e.key) {
      case 'ArrowRight':
      case ' ':
        e.preventDefault();
        navigateToSlide(presentIndex + 1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        navigateToSlide(presentIndex - 1);
        break;
      case 'Home':
        e.preventDefault();
        navigateToSlide(0);
        break;
      case 'End':
        e.preventDefault();
        navigateToSlide(presentSlides.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        exitPresentMode();
        break;
      case 'f':
      case 'F':
        if (e.ctrlKey || e.metaKey) break;
        e.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen();
        } else {
          document.documentElement.requestFullscreen();
        }
        break;
    }
  }

  function onPresentMouseMove() {
    if (presentNavBar) {
      presentNavBar.classList.add('visible');
      if (presentHideTimer) clearTimeout(presentHideTimer);
      presentHideTimer = setTimeout(function () {
        if (presentNavBar) presentNavBar.classList.remove('visible');
      }, 3000);
    }
  }

  // ── Init ───────────────────────────────────────────────

  function init() {
    // Inject @media print rules to hide editor UI
    var printStyle = document.createElement('style');
    printStyle.setAttribute('data-ailp', 'print');
    printStyle.textContent =
      '@media print {' +
      AILP_SELECTORS.join(', ') + ', script[data-ailp]' +
      ' { display: none !important; }' +
      '}';
    document.head.appendChild(printStyle);

    // Poll HTTP server for extension commands (bypasses webview message channel)
    setInterval(function () {
      fetch('/__ailp_cmd')
        .then(function (r) { return r.json(); })
        .then(function (data) {
            // commands handled via postMessage
          })
        .catch(function () { /* server not ready yet */ });
    }, 500);

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        createUI();
        setupKeyboard();
        setupCommunication();
        enterSelectMode();
      });
    } else {
      createUI();
      setupKeyboard();
      setupCommunication();
      enterSelectMode();
    }
  }

  init();
})();
