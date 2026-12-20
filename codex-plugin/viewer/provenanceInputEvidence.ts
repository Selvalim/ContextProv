import { z } from "zod";
import type { InputContextOccurrence, InputSourceContent } from "./provenanceTypes";

const sourceId = z.string().regex(/^SRC-[a-f0-9]{32}$/);
const inputContentId = z.string().regex(/^O\d+I\d+$/);
const sourceBody = z.strictObject({
  content_id: inputContentId,
  field_path: z.string().nullable(),
  content: z.string(),
  source_id: sourceId,
});

const mapping = z.strictObject({
  content_id: inputContentId,
  content_location: z.literal("input"),
  mapping_type: z.literal("span"),
  span: z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
    .refine((span) => span.end > span.start, "source span must be nonempty"),
  field_path: z.string().nullable(),
  trace_content_id: z.string().nullable().optional(),
  source_id: sourceId.optional(),
  occurrence_id: z.string().regex(/^OCC-[a-f0-9]{32}$/).optional(),
  variant_id: z.string().min(1).optional(),
  part_index: z.number().int().nonnegative().optional(),
});

const occurrence = z.strictObject({
  occurrence_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
  source_unit_id: z.string().regex(/^A\d+U\d+$/),
  content: z.string(),
  raw_content_mappings: z.array(mapping).min(1),
});

const bodyKey = (value: { content_id: string; field_path: string | null }) =>
  JSON.stringify([value.content_id, value.field_path]);

/** Parse the public boundary; source-body semantics are verified by the producer. */
export const parseOperationInputEvidence = (
  operationId: string,
  sourceContents: unknown,
  inputOccurrences: unknown,
): { source_contents: InputSourceContent[]; input_occurrences: InputContextOccurrence[] } => {
  const sources = z.array(sourceBody).parse(sourceContents);
  const occurrences = z.array(occurrence).parse(inputOccurrences);
  const sourcesByKey = new Map<string, InputSourceContent>();
  for (const source of sources) {
    if (!source.content_id.startsWith(`${operationId}I`)) {
      throw new Error(`${operationId}: source body references another operation`);
    }
    const key = bodyKey(source);
    if (sourcesByKey.has(key)) throw new Error(`${operationId}: duplicate decoded source body`);
    sourcesByKey.set(key, source);
  }
  const occurrenceIds = new Set<string>();
  for (const current of occurrences) {
    if (occurrenceIds.has(current.occurrence_id)) throw new Error(`${operationId}: duplicate input occurrence ID`);
    occurrenceIds.add(current.occurrence_id);
    for (const reference of current.raw_content_mappings) {
      const source = sourcesByKey.get(bodyKey(reference));
      if (!source || (reference.source_id !== undefined && reference.source_id !== source.source_id)) {
        throw new Error(`${operationId}: occurrence references an unknown decoded source body`);
      }
    }
  }
  return { source_contents: sources, input_occurrences: occurrences };
};
