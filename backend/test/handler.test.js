import test from "node:test";
import assert from "node:assert/strict";
import {
  parseLessonResponse,
  sanitizeStoredLesson,
  validateCheckContext,
  validateDoubtContext,
  validateLesson
} from "../src/handler.js";

function validLesson(stepCount = 6) {
  return {
    title: "Photosynthesis",
    checkQuestion: "What does chlorophyll capture?",
    steps: Array.from({ length: stepCount }, (_, index) => ({
      heading: `Step ${index + 1}`,
      explanation: "Plants use light to make food.",
      boardText: "Light + water + carbon dioxide"
    }))
  };
}

test("accepts lessons with short or detailed adaptive lengths", () => {
  assert.doesNotThrow(() => validateLesson(validLesson(2)));
  assert.doesNotThrow(() => validateLesson(validLesson()));
  assert.doesNotThrow(() => validateLesson(validLesson(10)));
});

test("rejects a lesson with a missing teaching step", () => {
  const lesson = validLesson(1);
  assert.throws(() => validateLesson(lesson), /invalid structure/);
});

test("rejects lessons longer than the adaptive step limit", () => {
  assert.throws(() => validateLesson(validLesson(11)), /invalid structure/);
});

test("requires a short check question for a full lesson", () => {
  const lesson = validLesson(2);
  delete lesson.checkQuestion;
  assert.throws(
    () => validateLesson(lesson, { minSteps: 2, maxSteps: 10, requireCheckQuestion: true }),
    /invalid structure/
  );
});

test("rejects an oversized explanation", () => {
  const lesson = validLesson();
  lesson.steps[0].explanation = "x".repeat(1801);
  assert.throws(() => validateLesson(lesson), /invalid lesson step/);
});

test("parses a lesson returned as JSON", () => {
  const lesson = validLesson();
  const parsed = parseLessonResponse(JSON.stringify(lesson));
  assert.equal(parsed.title, lesson.title);
  assert.equal(parsed.steps.length, 6);
});

test("sanitizes lessons before cloud storage by dropping generated audio and extra fields", () => {
  const lesson = validLesson(2);
  lesson.steps[0].audioBase64 = "generated audio";
  lesson.internalNote = "not part of the stored notes";

  const saved = sanitizeStoredLesson(lesson);

  assert.equal("audioBase64" in saved.steps[0], false);
  assert.equal("internalNote" in saved, false);
  assert.equal(saved.steps[0].boardText, lesson.steps[0].boardText);
});

test("parses JSON wrapped in a markdown code fence", () => {
  const lesson = validLesson();
  const parsed = parseLessonResponse(`\`\`\`json\n${JSON.stringify(lesson)}\n\`\`\``);
  assert.equal(parsed.title, lesson.title);
});

test("rejects malformed model output", () => {
  assert.throws(() => parseLessonResponse("not a lesson"), /no JSON lesson/);
});

test("accepts a complete current-step context for a doubt", () => {
  const context = validateDoubtContext({
    title: "Photosynthesis",
    stepNumber: 2,
    totalSteps: 6,
    currentStep: {
      heading: "Where does it happen?",
      explanation: "Chlorophyll captures light.",
      boardText: "Leaf → chlorophyll → light",
      audioBase64: "not sent back to the model"
    }
  });
  assert.equal("audioBase64" in context.currentStep, false);
});

test("accepts concise doubt answers with one to three steps", () => {
  const answer = validLesson(2);
  assert.doesNotThrow(() => validateLesson(answer, { minSteps: 1, maxSteps: 3 }));
  assert.throws(() => validateLesson(validLesson(4), { minSteps: 1, maxSteps: 3 }), /invalid structure/);
});

test("rejects a doubt context with an impossible step number", () => {
  assert.throws(() => validateDoubtContext({
    title: "Photosynthesis",
    stepNumber: 7,
    totalSteps: 6,
    currentStep: {
      heading: "Where does it happen?",
      explanation: "Chlorophyll captures light.",
      boardText: "Leaf → chlorophyll → light"
    }
  }), /context is incomplete/);
});

test("accepts and sanitizes lesson context for checking a student answer", () => {
  const context = validateCheckContext({
    title: "Photosynthesis",
    question: "What does chlorophyll capture?",
    keyPoints: ["Chlorophyll captures light.", "Plants use light to make food."],
    audioBase64: "not needed for answer checking"
  });
  assert.equal(context.keyPoints.length, 2);
  assert.equal("audioBase64" in context, false);
});
