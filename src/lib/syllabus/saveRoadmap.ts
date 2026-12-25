import prisma from "../db.js";
import { roadmapTree } from "../roadmapTree.js";
import type { DocumentType, Prisma } from "../../generated/prisma/client.js";

type RoadmapContent = {
  name: string;
  units: {
    name: string;
    sourceLabel?: string | null;
    topics: { name: string; subTopics: string[] }[];
  }[];
};

type RoadmapMeta = {
  userId: string;
  documentType?: DocumentType | null;
  examOrBoard?: string | null;
  subjectGroup?: string | null;
  spaceId: string;
  promptVersion?: string | null;
  uploadId?: string | null;
};

// Save an extracted roadmap; position keeps the syllabus order from the AI output.
// Pass a transaction client as `db` to save it together with other changes.
export function saveRoadmap(
  content: RoadmapContent,
  meta: RoadmapMeta,
  db: Pick<Prisma.TransactionClient, "roadmap"> = prisma,
) {
  return db.roadmap.create({
    data: {
      name: content.name,
      userId: meta.userId,
      documentType: meta.documentType ?? null,
      examOrBoard: meta.examOrBoard ?? null,
      subjectGroup: meta.subjectGroup ?? null,
      spaceId: meta.spaceId,
      promptVersion: meta.promptVersion ?? null,
      uploadId: meta.uploadId ?? null,
      units: {
        create: content.units.map((unit, unitIndex) => ({
          name: unit.name,
          sourceLabel: unit.sourceLabel ?? null,
          position: unitIndex,
          topics: {
            create: unit.topics.map((topic, topicIndex) => ({
              name: topic.name,
              position: topicIndex,
              subTopics: {
                create: topic.subTopics.map((subTopic, subTopicIndex) => ({
                  name: subTopic,
                  position: subTopicIndex,
                })),
              },
            })),
          },
        })),
      },
    },
    include: roadmapTree,
  });
}
