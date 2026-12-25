import AppError from "../error/appError.js";
import type { ExtractTarget } from "../prompt/extractPrompt.js";
import type { StoredSubject } from "./subjects.js";
import type { GenerateBody } from "../../validationSchema/requestSchemas.js";

// What to extract for a generate request. No database or API imports, so tests can load it.

// index: the subject's position in the analysis, or null for a custom subject
export type Target = ExtractTarget & { index: number | null };

// Picked subjects from the analysis (by index, duplicates dropped), or one custom subject
// whose optional page range is kept inside the PDF and in order
export function resolveTargets(
  subjects: StoredSubject[],
  body: GenerateBody,
  pageCount: number,
): Target[] {
  if ("subjectIndexes" in body) {
    return [...new Set(body.subjectIndexes)].map((index) => {
      const subject = subjects[index];
      if (!subject) {
        throw new AppError(`Subject ${index} does not exist in this upload`, 400);
      }
      return {
        index,
        name: subject.name,
        group: subject.group,
        pages: { start: subject.startPage, end: subject.endPage },
      };
    });
  }

  const { name, startPage, endPage } = body.custom;
  const clamp = (page: number) => Math.min(Math.max(page, 1), pageCount);
  const start = startPage === undefined ? null : clamp(startPage);
  const end = endPage === undefined ? start : clamp(endPage);
  return [
    {
      index: null,
      name,
      group: null,
      pages:
        start === null || end === null
          ? null
          : { start: Math.min(start, end), end: Math.max(start, end) },
    },
  ];
}

// Generated roadmaps keep the subject's name and group, so this key identifies a subject
// within a space (two subjects can share a name, e.g. "General Studies" in Paper I and II)
export const subjectKey = (name: string, group: string | null) =>
  `${name}\u0000${group ?? ""}`;
