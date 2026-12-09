/**
 * @fileoverview What a provision read derives from its fetched fragment, short
 * of the parsed tree: the fragment's root `IdURI` and metadata, and for the
 * provision read its fields, the elements enclosing it, the paths inside it
 * indexed for the effects check, the fragment's effects on it, its render, and
 * for an oversized provision its chunks, the count of the child provisions an
 * outline of it lists and how much of its text they hold. An oversized
 * provision's state is kept on its fragment's response cache entry, its bytes
 * counted in the cache bound, so each call of a `text_offset` walk slices
 * state already built.
 * @module services/legislation/fragment-state
 */

import { CitedPaths, effectTouches } from './clml/effects.js';
import type { DocumentMetadata } from './clml/metadata.js';
import {
  fragmentOutline,
  type OutlineCoverage,
  type OutlinePage,
  type OutlineWindow,
  outlineCoverage,
} from './clml/outline.js';
import { provisionHeading } from './clml/provision-heading.js';
import { type Chunks, chunkRendered, type Rendered, renderNodes } from './clml/render.js';
import { provisionLabel } from './provision-path.js';
import { type DerivedState, stringBytes } from './response-cache.js';
import type { EffectRecord } from './types.js';
import {
  attr,
  elements,
  findDescendants,
  findPath,
  legislationPath,
  type XmlElement,
} from './xml.js';

/** A fragment whose rendered size (`RenderResult.chars`) exceeds this returns an outline instead. */
export const TEXT_BUDGET_CHARS = 20_000;
/** A fragment over budget with no smaller child provisions is returned whole up to this rendered size, and in chunks of at most this size past it or when read with `text_offset`. */
export const TEXT_CEILING_CHARS = 2 * TEXT_BUDGET_CHARS;

/**
 * Upper bounds, on Bun and Node, of what one string header, small object and
 * collection slot hold, for the bytes a kept state charges the response cache.
 */
const STRING_BYTES = 48;
const OBJECT_BYTES = 96;
const SLOT_BYTES = 16;
/** A line's share of a chunk plan: its offset and the references it carries. */
const CHUNK_LINE_BYTES = 4 * OBJECT_BYTES;
/** A fragment's metadata short of its effect records, and each effect record. */
const METADATA_BYTES = 64 * 1024;
const EFFECT_BYTES = 4 * 1024;

/** A string's bytes: its header and its characters, at the width {@link stringBytes} counts. */
function heldString(value: string): number {
  return STRING_BYTES + stringBytes(value);
}

/** The document body container (`Primary`, `Secondary`, `EURetained`, …). */
export function bodyRoot(root: XmlElement): XmlElement | undefined {
  return elements(root).find(
    (el) =>
      !['ukm:Metadata', 'Contents', 'Commentaries', 'Resources', 'Footnotes'].includes(el.name),
  );
}

/** An oversized provision's text as it is served. */
export interface Oversized {
  /** The chunks a read with `text_offset` returns. */
  chunks: Chunks;
  /** How much of the text the listed child provisions hold; absent when none are listed or more renders outside them. */
  coverage?: OutlineCoverage;
  /** How many child provisions an outline of it lists. */
  listed: number;
}

/** What a read of one provision derives from its fragment. */
export interface ProvisionState {
  /** An upper bound of the bytes this state holds in memory beyond the fragment's body and metadata. */
  bytes: number;
  /** The rendered element's `DocumentURI`, naming which of a provision's per-extent texts it is (Design Decision 93). */
  documentUri?: string;
  /** The elements enclosing the provision that the fragment names with an `IdURI`, outermost first, body excluded (Design Decision 85). */
  enclosed: { heading?: string; label: string; path: string }[];
  /** The nearest `RestrictExtent`, the provision's own first. */
  extent?: string;
  heading?: string;
  /** The paths of the served item inside the provision, its own and those nesting under it excluded. */
  inside: CitedPaths;
  /** Present when the render is over {@link TEXT_BUDGET_CHARS}. */
  oversized?: Oversized;
  /** The fragment's unapplied effects touching the provision. */
  own: EffectRecord[];
  /** Absent when the fragment has no body to render. */
  rendered?: Rendered;
  status?: string;
  /** The text window's ends, both from the nearest element recording either: mixing elements yields a window no element records. */
  validFrom?: string;
  validTo?: string;
}

/** The provision element a fragment holds at `fullPath`, the elements above it, and what a read of it renders. */
function locate(root: XmlElement, fullPath: string) {
  const body = bodyRoot(root);
  const path = body
    ? findPath(body, (el) => legislationPath(attr(el, 'IdURI')) === fullPath)
    : undefined;
  const target = path?.at(-1) ?? body;
  const ancestors = [root, ...(body ? [body] : []), ...(path?.slice(0, -1) ?? [])];
  const parent = ancestors.at(-1);
  const grouped =
    target?.name === 'P1' &&
    parent?.name === 'P1group' &&
    elements(parent).filter((c) => attr(c, 'DocumentURI')).length === 1;
  return {
    body,
    /** The elements enclosing the target below the body, outermost first. */
    chain: path?.slice(0, -1) ?? [],
    ancestors,
    grouped,
    parent,
    renderAs: grouped ? (parent as XmlElement) : target,
    target,
  };
}

/** Derives a read's state of `provision` of `item` from its fragment's parsed tree and metadata. */
export function provisionState(
  root: XmlElement,
  md: DocumentMetadata,
  item: string,
  provision: string,
): ProvisionState {
  const fullPath = `${item}/${provision}`;
  const { body, chain, ancestors, grouped, parent, renderAs, target } = locate(root, fullPath);
  const nearest = [target, ...ancestors.toReversed()];
  const windowed = nearest.find(
    (el) => attr(el, 'RestrictStartDate') ?? attr(el, 'RestrictEndDate'),
  );
  /** A fragment element's path when it lies in the served item. */
  const pathOf = (el: XmlElement) => {
    const p = legislationPath(attr(el, 'IdURI'));
    return p?.startsWith(`${item}/`) ? p : undefined;
  };
  const enclosed = chain.flatMap((el, i) => {
    const p = pathOf(el);
    if (!p || p === `${item}/body`) return [];
    const rel = p.slice(item.length + 1);
    const heading = provisionHeading(el, i === 0 ? body : chain[i - 1]);
    return [{ path: rel, label: provisionLabel(rel), ...(heading ? { heading } : {}) }];
  });
  const inside = renderAs
    ? new Set(
        findDescendants(renderAs, (el) => attr(el, 'IdURI') !== undefined).flatMap((el) => {
          const p = pathOf(el);
          return p && p !== fullPath && !p.startsWith(`${fullPath}/`) ? [p] : [];
        }),
      )
    : new Set<string>();
  const rendered = renderAs ? renderNodes(root, [renderAs]) : undefined;
  const heading = target ? provisionHeading(target, parent) : undefined;
  const status = attr(target, 'Status') ?? (grouped ? attr(parent, 'Status') : undefined);
  const extent = nearest.map((el) => attr(el, 'RestrictExtent')).find((v) => v !== undefined);
  const documentUri = attr(target, 'DocumentURI');
  const validFrom = attr(windowed, 'RestrictStartDate');
  const validTo = attr(windowed, 'RestrictEndDate');
  let oversized: Oversized | undefined;
  if (rendered && target && renderAs && rendered.chars > TEXT_BUDGET_CHARS) {
    const listed = fragmentOutline(root, target, item, { offset: 0, max: 0 }).total;
    const coverage = listed > 0 ? outlineCoverage(target, renderAs, item) : undefined;
    oversized = {
      chunks: chunkRendered(rendered, TEXT_CEILING_CHARS),
      listed,
      ...(coverage ? { coverage } : {}),
    };
  }
  let bytes = rendered ? renderedBytes(rendered) : 0;
  if (oversized && rendered) {
    bytes +=
      CHUNK_LINE_BYTES * rendered.lines.length + 2 * SLOT_BYTES * rendered.annotations.length;
  }
  /** Each contained path is held as its index key and its segments below the item, each a string. */
  for (const p of inside) {
    const below = p.slice(item.length + 1);
    const segments = below.split('/').length;
    bytes += heldString(below) + stringBytes(below) + OBJECT_BYTES + 2 * SLOT_BYTES;
    bytes += segments * (STRING_BYTES + SLOT_BYTES);
  }
  return {
    bytes,
    enclosed,
    inside: new CitedPaths([...inside]),
    own: md.unappliedEffects.filter((e) => effectTouches(e, 'affected', fullPath)),
    ...(documentUri ? { documentUri } : {}),
    ...(extent ? { extent } : {}),
    ...(heading ? { heading } : {}),
    ...(oversized ? { oversized } : {}),
    ...(rendered ? { rendered } : {}),
    ...(status ? { status } : {}),
    ...(validFrom ? { validFrom } : {}),
    ...(validTo ? { validTo } : {}),
  };
}

/** One window of the outline of the child provisions of the provision at `fullPath`, read from its fragment's parsed tree. */
export function provisionOutline(
  root: XmlElement,
  item: string,
  fullPath: string,
  window: OutlineWindow,
): OutlinePage {
  const { target } = locate(root, fullPath);
  return target ? fragmentOutline(root, target, item, window) : { entries: [], total: 0 };
}

/**
 * The state of an oversized provision read, kept on its fragment's response
 * cache entry while the entry holds the body it was derived from: the
 * fragment's root `IdURI` and metadata, the provision path it was derived
 * for, and that provision's state. `bytes` bounds what it holds in memory.
 */
export class FragmentState implements DerivedState {
  readonly bytes: number;

  constructor(
    readonly idUri: string | undefined,
    readonly md: DocumentMetadata,
    readonly fullPath: string,
    readonly provision: ProvisionState,
  ) {
    this.bytes = METADATA_BYTES + EFFECT_BYTES * md.unappliedEffects.length + provision.bytes;
  }
}

/** The bytes a rendered provision holds: its text, each line (and the table header block it repeats), footnote and annotation, with their objects. */
function renderedBytes(rendered: Rendered): number {
  let bytes = heldString(rendered.text);
  for (const line of rendered.lines) {
    bytes += OBJECT_BYTES + SLOT_BYTES + heldString(line.text);
    if (line.header !== undefined) bytes += heldString(line.header);
  }
  for (const note of rendered.footnotes) bytes += SLOT_BYTES + heldString(note);
  for (const a of rendered.annotations) {
    bytes += OBJECT_BYTES + 2 * SLOT_BYTES;
    bytes += heldString(a.label) + heldString(a.type) + heldString(a.type_label);
    bytes += heldString(a.text);
    for (const c of a.citations) {
      bytes += OBJECT_BYTES + SLOT_BYTES + heldString(c.uri);
      if (c.title !== undefined) bytes += heldString(c.title);
    }
  }
  return bytes;
}
