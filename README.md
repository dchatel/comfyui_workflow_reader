# ComfyUI Workflow Reader

Read-only viewer for ComfyUI workflows. Runs entirely in the browser: no ComfyUI, no Python, no server. Files never leave your machine.

**Open it:** https://dchatel.github.io/comfyui_workflow_reader/

Or download `index.html`, `workflow-reader.js` and `workflow-reader.css` and open `index.html` locally.

## Supported inputs

- `.json` — UI workflow or API prompt (API prompts get an automatic layout)
- `.png` — `workflow` / `prompt` text chunks
- `.webp` — ComfyUI EXIF metadata
- `.mp4` / `.mov` — container metadata (native ComfyUI and VideoHelperSuite)
- anything else (`.webm`, `.mkv`…) — raw scan for an embedded workflow

Drop a file on the page, use **Open…**, or paste (Ctrl+V).

## Usage

- Wheel to zoom, drag to pan, `F` to fit.
- Drag a node to move it, its bottom-right corner to resize it, ▾/▸ to collapse or expand it (**Expand all** for every node).
- Click a widget value to copy it; click a node for the side panel with full values and connections.
- Double-click a subgraph node (or ⤵) to enter it; `Esc` / breadcrumb to go back.
- Search with `/` or Ctrl+F, Enter for next match.
- **Copy JSON** / **.json** extracts the workflow from an image or video.

## Comparing two workflows

Drop two files at once, or click **Compare** and drop (or open, or paste) the second file in the right half. Both graphs are shown side by side with the changes marked; the views share camera, subgraph level and selection. `C` dims what did not change, `N` / Shift+N go through the changes. Keys and paste go to the last clicked half.

## Reusing the reader

`workflow-reader.js` (classic script, no build) and `workflow-reader.css` can be embedded in other pages:

```js
const view = WorkflowReader.createView(container);   // toolbar, graph, side panel
const r = await WorkflowReader.extract(bytes);        // Uint8Array -> { workflow, prompt } or null
if (r) view.open(r, 'image.png');
addEventListener('keydown', e => view.handleKey(e));  // F, /, Esc…
```

`view.tools` is a slot in the toolbar for the host's own buttons.

`WorkflowReader.link(a, b)` links two views to compare their workflows: changed values, nodes and links are marked, the views share camera, subgraph level and selection, `C` dims what did not change and `N` / Shift+N go through the changes. `link(a, null)` unlinks.
