# Local MiniMax H3

Open **Settings → Local H3** to detect an existing service, start setup, cancel a download or retry it. The desktop sidecar uses its own Node runtime. No system Node, Python package manager or compiler is required for desktop setup.

| Platform | Setup |
| --- | --- |
| Windows x64 with NVIDIA RTX 30 series or later, 8 GB VRAM or more | Launch Local H3. OpenTV downloads FreeVideo to `~/.opentv/local-h3/FreeVideo.exe`. In FreeVideo choose a ComfyUI folder and **Install & launch**. Rescan and connect if startup takes over 45 seconds. |
| Signed Apple Silicon desktop, macOS 15+, 24 GB unified memory or more | Choose a folder on an internal or external SSD containing (or intended to contain) `FL2VA/`. Allow 140 GiB including cached files. Start setup to verify existing files and download missing or damaged files. |
| Linux or a separately installed runtime | Start FreeVideo or ComfyUI on loopback port 8188, or SGLang on 30000 or 8000, then rescan and connect. |
| Low-VRAM Vulkan GPU (4 GB RAM + 6 GB VRAM: NVIDIA 20/30/40 series, AMD Radeon, Intel Arc) | Run `bash scripts/local-h3/setup-h3.sh --engine h3-ncnn [--mirror cn]` (or download the portable ZIP from [nihui/h3-ncnn-vulkan](https://github.com/nihui/h3-ncnn-vulkan/releases) + weights from `nihui-szyl/h3-ncnn` / ModelScope `nihuisyzl/h3-ncnn`), then rescan and connect. No Python, CUDA, or FFmpeg required. |

FreeVideo manages its own ComfyUI installation, models, updates and offline packs. Cancelling OpenTV setup after FreeVideo opens stops the readiness check. Use FreeVideo to manage its downloads. Stop local H3 or quit OpenTV to close a FreeVideo process launched by this desktop session. Separately launched services stay running. The h3.c installer only manages FL2VA. Ref2VA and FreeVideo model packs are separate.

Windows setup checks the pinned release size, SHA-256 and Windows Authenticode trust with the pinned FlashML LLC leaf certificate on each launch. OpenTV uses Windows PowerShell only for a fixed read-only signature query with no policy override. A blocked trust probe fails closed. OpenTV never searches the Desktop for programs to execute.

Downloads are streamed into sibling partial files. After cancellation select the same folder and retry. A server that ignores Range restarts that file. A digest failure discards the bad partial. Existing versions remain until a verified replacement is ready. After stopping setup, remove only unwanted `.part` or `.part.exe` files to discard partial downloads. Avoid deleting shared model folders.

## Use a custom ComfyUI image workflow

If your server does not have the `MiniMaxH3ImageGenerate` node, you can use a working ComfyUI image graph with the Local H3 image model.

For a standard text-to-image checkpoint, copy [the sample graph](./comfy-image.example.json), replace `your-checkpoint.safetensors` with the checkpoint name shown in ComfyUI, and go to step 4. The sample requires a checkpoint that provides a model, CLIP and a VAE.

1. Run your own graph once in ComfyUI and use **File → Export (API)**. Keep the checkpoint, node IDs, links and a `SaveImage` output. The regular editor export with a `nodes` array cannot be submitted to `/prompt`.
2. In the positive text encoder's inputs, replace the prompt text with `"{{PROMPT}}"`. You can also use it inside a string such as `"Portrait of {{PROMPT}}"`. Set the negative encoder text to `"{{NEGATIVE_PROMPT}}"` if needed. It defaults to an empty string.
3. To use the canvas dimensions and seed, set the corresponding input values to `"{{WIDTH}}"`, `"{{HEIGHT}}"` and `"{{SEED}}"`. Keep the quotes in the JSON file. OpenTV sends whole numeric placeholders as numbers.
4. Set `OPENTV_LOCAL_H3_IMAGE_WORKFLOW` in the server environment to the absolute path of the edited JSON file, then restart OpenTV. For example, in PowerShell run `$env:OPENTV_LOCAL_H3_IMAGE_WORKFLOW = 'C:\Workflows\portrait.json'` before `npm run dev`. Inline API JSON also works.

For **image-to-image**, export a separate editing graph. Set the `image` input of its `LoadImage` node to `"{{REF_IMAGE_1}}"` and use the same prompt placeholders. Point `OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW` at this file and restart. Text-only jobs continue to use the text-to-image graph.

For two references, use `"{{REF_IMAGE_1}}"` and `"{{REF_IMAGE_2}}"` in the two loaders. Number the slots in canvas input order. OpenTV appends optional character references only when the full set fits the remaining slots. If they do not fit and there are no direct inputs, the job uses the text-to-image graph. Reuse a slot to feed the same image to several nodes. An edit graph with no `{{REF_IMAGE_1}}` or a gap in the numbering fails validation before upload, even when all references are optional. OpenTV uploads each reference once and binds the filename returned by ComfyUI.

OpenTV keeps saved images in batch order. Temporary previews are used only if no saved image downloads successfully.

Both settings apply to ComfyUI and FreeVideo image jobs in that server process. Use a trusted graph and endpoint. OpenTV sends the graph to the configured server, so keep credentials out of it. Clear both settings and restart to restore the default behavior. Video jobs continue to use `OPENTV_LOCAL_H3_WORKFLOW`.

## Use a custom ComfyUI video workflow

Set `OPENTV_LOCAL_H3_WORKFLOW` to the path of a ComfyUI API graph or inline JSON and restart OpenTV. Put `"{{PROMPT}}"` and `"{{MODEL}}"` in text fields. For image inputs, use `"{{FIRST_FRAME}}"`, `"{{LAST_FRAME}}"` or `"{{REF_IMAGE_1}}"` in the corresponding loaders. Numeric inputs accept bare tokens such as `"fps": {{FPS}}`. The other numeric tokens are `{{FRAMES}}`, `{{SEED}}`, `{{WIDTH}}` and `{{HEIGHT}}`. Quoted video tokens stay strings.

For **reference-to-video**, a custom ComfyUI or FreeVideo graph needs `"{{REF_IMAGE_1}}"` in a loader's `image` input even for a single reference. For more images, add `"{{REF_IMAGE_2}}"` and so on in canvas reference order. Use one numbered slot per image without gaps. Reusing a slot reads the same upload. The built-in ComfyUI and FreeVideo graphs still accept one reference image.

To use the video node’s negative prompt in ComfyUI or FreeVideo, set the negative text encoder’s text input to `"{{NEGATIVE_PROMPT}}"`. An unset negative prompt becomes an empty string. Keep a fixed text value in the graph if you want the same exclusions for every shot.

OpenTV checks the graph structure before uploading frames. If the file cannot be read or parsed, repair it and retry with the same MCP execution key. ComfyUI still validates the installed nodes and their inputs when the job is submitted.

## Interfaces

- `POST /api/local-h3/start` accepts `engine` (auto, freevideo, comfyui, h3c or h3-ncnn), optional `port`, `mirror` (default or cn) and an optional absolute `modelFolder` for h3.c / h3-ncnn. `cn` tries hf-mirror.com before Hugging Face with identical pins.
- `GET /api/local-h3/logs` returns live progress and the current session log. `POST /api/local-h3/cancel` cancels that process's setup. `POST /api/local-h3/stop` stops an owned FreeVideo process when the log response reports `managed: true`.
- MCP `opentv_local_h3_status` accepts `action` values `status`, `start` and `cancel`. Use the same server process for cancellation.
- Provider writes use the active sidecar configuration and the shared provider file lock. The source-tree registrar respects `--config`, `OPENTV_CONFIG_PATH` and `OPENTV_API_ENV=test`.

## Updating pins

- Review [FreeVideo releases](https://github.com/FlashML-org/FreeVideo/releases) and update the version, URL, byte count, release digest and SHA-256 of the DER signer certificate together in `server/providers/h3-freevideo.ts`. Confirm a valid Authenticode chain on Windows.
- `fl2va.json` records the [MiniMaxAI/MiniMax-H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) revision, exact file sizes and SHA-256 digests. Use the Hugging Face model API with `blobs=true` for LFS digests. For small JSON files check the Git blob ID against that revision and hash the bytes. No upstream Python files are installed. Model use is subject to the upstream license.
- Mac packaging builds [antirez/h3.c](https://github.com/antirez/h3.c) from the pinned, hash-checked archive in `desktop/scripts/build-h3.mjs`. The bundle includes the Metal shader, MIT license and third-party BSD notice. The helper uses OpenTV's OpenH264 FFmpeg and must be signed by the app's team. Update the source-tree build revision in `setup-h3.sh` at the same time.
- The optional developer scripts require a source checkout, dependencies and Node 22.19+. `bash scripts/local-h3/setup-h3.sh --engine h3c --build-only` also requires the Apple SDK and build tools. `--offline-dir` validates an existing model without downloading. The desktop package excludes these scripts.
