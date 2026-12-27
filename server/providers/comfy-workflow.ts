import { readFile } from 'node:fs/promises';
import { NodeValidationError, validationMessage } from '../../shared/node-validation.ts';

type ComfyNode = { class_type: string; inputs: Record<string, unknown> };
type Graph = Record<string, ComfyNode>;
export type PreparedImageWorkflow = { graph?: Graph; referenceCount: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isGraph(value: unknown): value is Graph {
  return isRecord(value) && Object.keys(value).length > 0 && Object.values(value).every(node =>
    isRecord(node) && typeof node.class_type === 'string' && node.class_type.trim() && isRecord(node.inputs));
}

async function readGraph(spec: string, setting: string, numbers?: Record<string, number>): Promise<Graph> {
  let graph: unknown;
  try {
    const text = spec.startsWith('{') ? spec : await readFile(spec, 'utf8');
    // Legacy video templates allow bare numeric tokens. Preserve quotes around string inputs.
    const json = text.replace(/^\uFEFF/, '');
    graph = JSON.parse(numbers ? json.replace(placeholder, (token, key) =>
      Object.hasOwn(numbers, key) ? String(numbers[key]) : token) : json);
  } catch {
    // Filesystem and JSON errors can include local paths or fragments of a private workflow.
    throw new NodeValidationError(`Cannot read ${setting}. Provide a readable ComfyUI API JSON file or inline JSON.`);
  }
  if (!isGraph(graph)) throw new NodeValidationError(`Export ${setting} in ComfyUI API format with class_type and inputs per node.`);
  return graph;
}

const placeholder = /\{\{([A-Z0-9_]+)\}\}/g;

function collectInputs(value: unknown, names: Set<string>) {
  if (typeof value === 'string') {
    for (const match of value.matchAll(placeholder)) names.add(match[1]);
  } else if (Array.isArray(value) || isRecord(value)) {
    for (const item of Object.values(value)) collectInputs(item, names);
  }
}

function bind(value: unknown, vars: Record<string, string | number>): unknown {
  if (Array.isArray(value)) return value.map(item => bind(item, vars));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, bind(v, vars)]));
  if (typeof value !== 'string') return value;

  // Keep numeric inputs numeric. Never expand tokens inside a prompt or an uploaded filename.
  const key = /^\{\{([A-Z0-9_]+)\}\}$/.exec(value)?.[1];
  if (key && Object.hasOwn(vars, key)) return vars[key];
  return value.replace(placeholder, (token, name) => Object.hasOwn(vars, name) ? String(vars[name]) : token);
}

export async function prepareComfyVideoWorkflow(
  spec: string | undefined, referenceCount: number,
  // Preflight only needs to parse the graph. Dispatch supplies the actual numeric inputs.
  numbers: Record<string, number> = { WIDTH: 1, HEIGHT: 1, FRAMES: 1, FPS: 1, SEED: 0 },
) {
  if (!spec) {
    if (referenceCount > 1) {
      throw new NodeValidationError(validationMessage('video_ref_single_image', 'en-US'), 'video_ref_single_image');
    }
    return;
  }
  const graph = await readGraph(spec, 'OPENTV_LOCAL_H3_WORKFLOW', numbers);
  // A shared graph may have an unused reference branch in frame or text mode.
  if (referenceCount > 0) {
    const names = new Set<string>();
    for (const node of Object.values(graph)) collectInputs(node.inputs, names);
    const slots = [...names].filter(name => name.startsWith('REF_IMAGE_'));
    if (slots.length !== referenceCount || slots.some((_, i) => !names.has('REF_IMAGE_' + (i + 1)))) {
      throw new NodeValidationError('OPENTV_LOCAL_H3_WORKFLOW needs one slot per reference image, numbered from {{REF_IMAGE_1}} without gaps.');
    }
  }
  // Keep the checked graph in memory until the server assigns the upload names.
  return (vars: Record<string, string>, references: string[]) => {
    const inputs: Record<string, string> = { ...vars, REF_IMAGE_1: '' };
    for (const [i, name] of references.entries()) inputs['REF_IMAGE_' + (i + 1)] = name;
    return bind(graph, inputs) as Graph;
  };
}

export async function prepareComfyImageWorkflow(
  textSpec: string | undefined, editSpec: string | undefined, directCount: number, optionalCount: number,
): Promise<PreparedImageWorkflow> {
  let referenceCount = directCount + optionalCount;
  const spec = referenceCount ? editSpec : textSpec;
  const setting = referenceCount ? 'OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW' : 'OPENTV_LOCAL_H3_IMAGE_WORKFLOW';
  const graph = spec ? await readGraph(spec, setting) : undefined;
  if (graph) {
    const names = new Set<string>();
    for (const node of Object.values(graph)) collectInputs(node.inputs, names);
    if (!names.has('PROMPT')) throw new NodeValidationError(`${setting} needs a {{PROMPT}} input.`);
    const slots = [...names].filter(name => name.startsWith('REF_IMAGE_'));
    if (!referenceCount && slots.length) throw new NodeValidationError(`Use {{REF_IMAGE_1}} only in the image edit workflow. Check ${setting}.`);
    const hasGap = slots.some((_, i) => !names.has('REF_IMAGE_' + (i + 1)));
    if (referenceCount && (!slots.length || hasGap)) {
      throw new NodeValidationError(`${setting} needs image slots numbered from {{REF_IMAGE_1}} without gaps.`);
    }
    // Only a valid edit graph may fall back when the optional character images do not fit.
    if (optionalCount && slots.length !== referenceCount) {
      referenceCount = directCount;
      if (!referenceCount) return prepareComfyImageWorkflow(textSpec, editSpec, 0, 0);
    }
    if (slots.length !== referenceCount) {
      throw new NodeValidationError(`${setting} must have one slot per image starting at {{REF_IMAGE_1}}. Expected ${referenceCount}, found ${slots.length}.`);
    }
  } else if (referenceCount > 1) {
    throw new NodeValidationError(`For multiple references, set ${setting} with slots {{REF_IMAGE_1}}, {{REF_IMAGE_2}} and so on.`);
  }
  return { graph, referenceCount };
}

export async function buildComfyImageWorkflow(
  graph: Graph | undefined,
  input: { prompt: string; negativePrompt?: string; width: number; height: number; seed: number },
  uploads: Array<() => Promise<string>>,
): Promise<Graph> {
  const { prompt, negativePrompt, width, height, seed } = input;
  if (graph) {
    const vars: Record<string, string | number> = {
      PROMPT: prompt, NEGATIVE_PROMPT: negativePrompt ?? '', WIDTH: width, HEIGHT: height, SEED: seed,
    };
    for (const [i, upload] of uploads.entries()) vars['REF_IMAGE_' + (i + 1)] = await upload();
    for (const node of Object.values(graph)) {
      node.inputs = bind(node.inputs, vars) as ComfyNode['inputs'];
    }
    return graph;
  }

  const refName = await uploads[0]?.();
  const builtin: Graph = {
    '1': {
      class_type: 'MiniMaxH3ImageGenerate',
      inputs: {
        prompt, ...(negativePrompt ? { negative_prompt: negativePrompt } : {}), width, height, seed,
        ...(refName ? { reference_image: ['3', 0] } : {}),
      },
    },
    '2': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'opentv_h3_img' } },
  };
  if (refName) builtin['3'] = { class_type: 'LoadImage', inputs: { image: refName } };
  return builtin;
}
