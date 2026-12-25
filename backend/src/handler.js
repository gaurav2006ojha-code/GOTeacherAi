import { randomUUID } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import { AIProjectClient } from "@azure/ai-projects";
import { ClientSecretCredential } from "@azure/identity";

const classes = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true }
});
const polly = new PollyClient({});
const secretsManager = new SecretsManagerClient({});
const secretCacheTtlMs = 5 * 60 * 1000;
let cachedOpenAIClient;
let cachedClientExpiresAt = 0;

const supportedLanguages = new Map([
  ["hi-IN", {
    name: "Hindi",
    instruction: "Use natural, clear Hindi in Devanagari, keeping familiar technical terms understandable.",
    voiceLanguageCode: "hi-IN",
    voiceId: "Aditi"
  }],
  ["hinglish", {
    name: "Hinglish",
    instruction: "Use conversational Hinglish: speak Hindi naturally and mix in common English technical terms. Write Hindi in Devanagari and English terms in Latin script.",
    voiceLanguageCode: "hi-IN",
    voiceId: "Aditi"
  }],
  ["en-IN", {
    name: "Indian English",
    instruction: "Use clear, conversational Indian English.",
    voiceLanguageCode: "en-IN",
    voiceId: "Aditi"
  }],
  ["en-US", {
    name: "English",
    instruction: "Use clear, conversational English.",
    voiceLanguageCode: "en-US",
    voiceId: "Joanna"
  }]
]);

export const handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return response(204, "");
  }

  const userId = getAuthenticatedUserId(event);
  if (!userId) {
    return response(401, { error: "Sign in before using the classroom." });
  }

  let request;
  try {
    request = JSON.parse(event.body || "{}");
  } catch {
    return response(400, { error: "Request body must be valid JSON." });
  }

  const route = `${event.httpMethod} ${event.resource}`;
  try {
    if (route === "GET /classes") {
      return await listClasses(userId);
    }
    if (route === "GET /classes/{classId}") {
      return await getClass(userId, event.pathParameters?.classId);
    }
    if (route === "PUT /classes/{classId}") {
      return await saveClass(userId, event.pathParameters?.classId, request);
    }
    if (route === "POST /classes/{classId}/turns") {
      return await addClassTurn(userId, event.pathParameters?.classId, request);
    }
    if (route === "POST /classes/{classId}/narration") {
      return await narrateSavedClass(userId, event.pathParameters?.classId);
    }
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return response(400, { error: error.message });
    }
    console.error("Class storage request failed.", error);
    return response(500, { error: "Your class could not be saved or loaded. Please try again." });
  }

  if (route !== "POST /lesson") {
    return response(404, { error: "That classroom route was not found." });
  }

  const topic = typeof request.topic === "string" ? request.topic.trim() : "";
  const language = supportedLanguages.get(request.language);
  const mode = request.mode ?? "lesson";

  if (!topic || topic.length > 500) {
    return response(400, { error: "Enter a topic or question up to 500 characters." });
  }

  if (!["lesson", "doubt", "check"].includes(mode)) {
    return response(400, { error: "Choose a lesson, doubt, or answer-check request." });
  }

  if (!language) {
    return response(400, { error: "Choose a supported teaching language." });
  }

  let context;
  if (mode === "doubt") {
    try {
      context = validateDoubtContext(request.context);
    } catch (error) {
      return response(400, { error: error.message });
    }
  } else if (mode === "check") {
    try {
      context = validateCheckContext(request.context);
    } catch (error) {
      return response(400, { error: error.message });
    }
  }

  if (
    !process.env.AZURE_AI_FOUNDRY_PROJECT_ENDPOINT ||
    !process.env.AZURE_AI_FOUNDRY_AGENT_NAME ||
    !process.env.AZURE_AI_FOUNDRY_SECRET_ARN
  ) {
    console.error("Azure AI Foundry configuration is incomplete.");
    return response(500, { error: "The lesson service is not configured." });
  }

  try {
    const lesson = await createLesson(topic, language, mode, context);
    const stepsWithAudio = await Promise.all(
      lesson.steps.map(async (step, index) => ({
        ...step,
        audioBase64: await synthesizeSpeech(
          mode === "lesson" && index === lesson.steps.length - 1
            ? `${step.explanation}\n\n${lesson.checkQuestion}`
            : step.explanation,
          language.voiceLanguageCode,
          language.voiceId
        )
      }))
    );

    return response(200, { ...lesson, steps: stepsWithAudio });
  } catch (error) {
    console.error("Lesson generation failed.", error);
    return response(502, { error: "The teacher could not prepare this lesson. Please try again." });
  }
};

function getAuthenticatedUserId(event) {
  const subject = event.requestContext?.authorizer?.claims?.sub;
  return typeof subject === "string" && subject ? subject : undefined;
}

function getClassesTableName() {
  const tableName = process.env.USER_CLASSES_TABLE;
  if (!tableName) {
    throw new Error("USER_CLASSES_TABLE is not configured.");
  }
  return tableName;
}

function validateClassId(classId) {
  if (typeof classId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(classId)) {
    throw new RequestValidationError("Invalid class identifier.");
  }
  return classId;
}

function classRecordKey(classId) {
  return `CLASS#${validateClassId(classId)}`;
}

export function sanitizeStoredLesson(lesson, { minSteps = 2, maxSteps = 10, requireCheckQuestion = true } = {}) {
  try {
    validateLesson(lesson, { minSteps, maxSteps, requireCheckQuestion });
  } catch (error) {
    throw new RequestValidationError(error.message);
  }
  return {
    title: lesson.title,
    ...(typeof lesson.checkQuestion === "string" ? { checkQuestion: lesson.checkQuestion } : {}),
    steps: lesson.steps.map((step) => ({
      heading: step.heading,
      explanation: step.explanation,
      boardText: step.boardText
    }))
  };
}

async function listClasses(userId) {
  const items = await queryUserRecords(userId, "CLASS#");
  const savedClasses = items
    .map((item) => ({
      classId: item.classId,
      title: item.title,
      language: item.language,
      status: item.status,
      currentStepIndex: item.currentStepIndex,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 100);
  return response(200, { classes: savedClasses });
}

async function getClass(userId, rawClassId) {
  const classId = validateClassId(rawClassId);
  const tableName = getClassesTableName();
  const [classResult, turns] = await Promise.all([
    classes.send(new GetCommand({
      TableName: tableName,
      Key: { userId, recordKey: classRecordKey(classId) }
    })),
    queryUserRecords(userId, `TURN#${classId}#`)
  ]);
  if (!classResult.Item) {
    return response(404, { error: "That saved class was not found in your account." });
  }

  return response(200, {
    classId: classResult.Item.classId,
    title: classResult.Item.title,
    language: classResult.Item.language,
    lesson: classResult.Item.lesson,
    currentStepIndex: classResult.Item.currentStepIndex,
    status: classResult.Item.status,
    createdAt: classResult.Item.createdAt,
    updatedAt: classResult.Item.updatedAt,
    turns: turns
      .sort((left, right) => left.recordKey.localeCompare(right.recordKey))
      .map(({ kind, question, studentAnswer, answer, createdAt }) => ({
        kind,
        question,
        ...(studentAnswer ? { studentAnswer } : {}),
        answer,
        createdAt
      }))
  });
}

async function saveClass(userId, rawClassId, request) {
  const classId = validateClassId(rawClassId);
  const lesson = sanitizeStoredLesson(request.lesson);
  const language = supportedLanguages.get(request.language);
  const currentStepIndex = request.currentStepIndex;
  const status = request.status;
  if (
    !language ||
    !Number.isInteger(currentStepIndex) ||
    currentStepIndex < 0 ||
    currentStepIndex >= lesson.steps.length ||
    !["in_progress", "completed"].includes(status)
  ) {
    throw new RequestValidationError("Saved class details are incomplete or invalid.");
  }

  const tableName = getClassesTableName();
  const key = { userId, recordKey: classRecordKey(classId) };
  const existing = await classes.send(new GetCommand({ TableName: tableName, Key: key }));
  const now = new Date().toISOString();
  const item = {
    ...key,
    classId,
    title: lesson.title,
    language: request.language,
    lesson,
    currentStepIndex,
    status,
    createdAt: existing.Item?.createdAt || now,
    updatedAt: now
  };
  if (Buffer.byteLength(JSON.stringify(item), "utf8") > 300_000) {
    return response(413, { error: "This class is too large to save. Keep the notes concise and try again." });
  }

  await classes.send(new PutCommand({ TableName: tableName, Item: item }));
  return response(200, {
    classId,
    title: item.title,
    status,
    currentStepIndex,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  });
}

async function addClassTurn(userId, rawClassId, request) {
  const classId = validateClassId(rawClassId);
  const question = typeof request.question === "string" ? request.question.trim() : "";
  const studentAnswer = typeof request.studentAnswer === "string"
    ? request.studentAnswer.trim()
    : undefined;
  if (
    !["doubt", "answer"].includes(request.kind) ||
    !question ||
    question.length > 500 ||
    (studentAnswer !== undefined && studentAnswer.length > 500) ||
    (request.kind === "answer" && !studentAnswer)
  ) {
    return response(400, { error: "The conversation entry is incomplete or invalid." });
  }

  let answer;
  try {
    answer = sanitizeStoredLesson(request.answer, {
      minSteps: 1,
      maxSteps: 3,
      requireCheckQuestion: false
    });
  } catch (error) {
    throw new RequestValidationError(error.message);
  }
  const tableName = getClassesTableName();
  const key = { userId, recordKey: classRecordKey(classId) };
  const classResult = await classes.send(new GetCommand({ TableName: tableName, Key: key }));
  if (!classResult.Item) {
    return response(404, { error: "That saved class was not found in your account." });
  }

  const now = new Date().toISOString();
  const turn = {
    userId,
    recordKey: `TURN#${classId}#${now}#${randomUUID()}`,
    classId,
    kind: request.kind,
    question,
    ...(studentAnswer ? { studentAnswer } : {}),
    answer,
    createdAt: now
  };
  await Promise.all([
    classes.send(new PutCommand({ TableName: tableName, Item: turn })),
    classes.send(new UpdateCommand({
      TableName: tableName,
      Key: key,
      UpdateExpression: "SET updatedAt = :updatedAt",
      ExpressionAttributeValues: { ":updatedAt": now }
    }))
  ]);
  return response(201, {
    turn: {
      kind: turn.kind,
      question: turn.question,
      ...(turn.studentAnswer ? { studentAnswer: turn.studentAnswer } : {}),
      answer: turn.answer,
      createdAt: turn.createdAt
    }
  });
}

async function narrateSavedClass(userId, rawClassId) {
  const classId = validateClassId(rawClassId);
  const result = await classes.send(new GetCommand({
    TableName: getClassesTableName(),
    Key: { userId, recordKey: classRecordKey(classId) }
  }));
  if (!result.Item) {
    return response(404, { error: "That saved class was not found in your account." });
  }

  const language = supportedLanguages.get(result.Item.language);
  if (!language) {
    return response(400, { error: "The saved class uses a voice that is no longer available." });
  }
  const lesson = sanitizeStoredLesson(result.Item.lesson);
  const steps = await Promise.all(lesson.steps.map(async (step, index) => ({
    ...step,
    audioBase64: await synthesizeSpeech(
      index === lesson.steps.length - 1 && lesson.checkQuestion
        ? `${step.explanation}\n\n${lesson.checkQuestion}`
        : step.explanation,
      language.voiceLanguageCode,
      language.voiceId
    )
  })));
  return response(200, { steps });
}

async function queryUserRecords(userId, keyPrefix) {
  const items = [];
  let lastEvaluatedKey;
  do {
    const result = await classes.send(new QueryCommand({
      TableName: getClassesTableName(),
      KeyConditionExpression: "userId = :userId AND begins_with(recordKey, :prefix)",
      ExpressionAttributeValues: { ":userId": userId, ":prefix": keyPrefix },
      ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {})
    }));
    items.push(...(result.Items || []));
    lastEvaluatedKey = result.LastEvaluatedKey;
  } while (lastEvaluatedKey);
  return items;
}

async function createLesson(topic, language, mode, context) {
  const lessonInstructions = mode === "doubt"
    ? [
      "The student has paused an ongoing class to ask a specific doubt.",
      `Current lesson context: ${JSON.stringify(context)}`,
      "Answer the doubt directly and clearly. Connect the answer to the current step, but do not restart the whole lesson.",
      "Choose 1-3 short steps, only as many as needed to clear the doubt.",
      "Set checkQuestion to an empty string."
    ]
    : mode === "check"
      ? [
        `The student is answering this teacher question: ${JSON.stringify(context.question)}`,
        `Lesson title and key board points: ${JSON.stringify(context)}`,
        `The student's answer is: ${JSON.stringify(topic)}`,
        "Give kind, specific feedback. If correct, explain briefly why. If partly correct or incorrect, gently correct the misconception and teach the missing idea without shaming the student.",
        "Choose 1-3 short feedback steps. Do not restart the original lesson.",
        "Set checkQuestion to an empty string."
      ]
      : [
        "Choose the lesson length based on the topic: use 2-3 steps for a simple or narrow question, 4-6 for a normal concept, and 7-10 for a broad or complex topic.",
        "Do not pad a simple answer. For a broad topic, build from prerequisites through worked examples, applications, and a recap.",
        "Each spoken explanation should be a few natural sentences, with depth matched to the topic.",
        "Add one short, relevant comprehension question in checkQuestion. The final spoken step should end by asking that question."
      ];
  const prompt = [
    "You are a careful, patient online teacher teaching a student live.",
    `Teach in ${language.name}. ${language.instruction}`,
    `The student's topic or question is: ${JSON.stringify(topic)}`,
    ...lessonInstructions,
    "Keep the teaching beginner-friendly, accurate, and logically ordered.",
    "For a normal lesson, make the final step recap the key idea.",
    "Write boardText as concise, attractive whiteboard notes with line breaks, labels, equations, or arrows when useful. Do not put the entire spoken explanation on the board.",
    "Return only a valid JSON object with this shape:",
    '{"title":"short lesson title","checkQuestion":"one comprehension question for a lesson, otherwise empty string","steps":[{"heading":"short step heading","explanation":"spoken explanation suited to the requested depth","boardText":"concise notes arranged for a whiteboard"}]}',
    "Keep explanations and board notes accurate, age-appropriate, and in the requested language.",
    "Do not include markdown, HTML, images, or claims that you performed actions outside the lesson."
  ].join("\n");

  const endpoint = new URL(process.env.AZURE_AI_FOUNDRY_PROJECT_ENDPOINT);
  if (endpoint.protocol !== "https:") {
    throw new Error("Azure AI Foundry project endpoint must use HTTPS.");
  }

  const openAIClient = await getFoundryOpenAIClient(endpoint);
  const conversation = await openAIClient.conversations.create({
    items: [{ type: "message", role: "user", content: prompt }]
  });

  const result = await openAIClient.responses.create({
    conversation: conversation.id
  });
  if (typeof result.output_text !== "string" || !result.output_text.trim()) {
    throw new Error("Azure AI Foundry agent returned no lesson content.");
  }

  const limits = mode === "lesson"
    ? { minSteps: 2, maxSteps: 10, requireCheckQuestion: true }
    : { minSteps: 1, maxSteps: 3 };
  return parseLessonResponse(result.output_text, limits);
}

async function getFoundryOpenAIClient(endpoint) {
  if (cachedOpenAIClient && Date.now() < cachedClientExpiresAt) {
    return cachedOpenAIClient;
  }

  const result = await secretsManager.send(new GetSecretValueCommand({
    SecretId: process.env.AZURE_AI_FOUNDRY_SECRET_ARN
  }));
  if (!result.SecretString) {
    throw new Error("Azure AI Foundry identity secret has no text value.");
  }

  let identity;
  try {
    identity = JSON.parse(result.SecretString);
  } catch {
    throw new Error("Azure AI Foundry identity secret must contain JSON credentials.");
  }

  if (
    typeof identity.tenantId !== "string" ||
    typeof identity.clientId !== "string" ||
    typeof identity.clientSecret !== "string" ||
    !identity.tenantId.trim() ||
    !identity.clientId.trim() ||
    !identity.clientSecret.trim()
  ) {
    throw new Error("Azure AI Foundry identity secret must contain tenantId, clientId, and clientSecret.");
  }

  const credential = new ClientSecretCredential(
    identity.tenantId,
    identity.clientId,
    identity.clientSecret
  );
  const projectClient = new AIProjectClient(
    endpoint.toString().replace(/\/+$/, ""),
    credential
  );

  cachedOpenAIClient = projectClient.getOpenAIClient({
    azureConfig: {
      allowPreview: true,
      agentName: process.env.AZURE_AI_FOUNDRY_AGENT_NAME
    }
  });
  cachedClientExpiresAt = Date.now() + secretCacheTtlMs;
  return cachedOpenAIClient;
}

export function parseLessonResponse(content, stepLimits) {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Azure AI Foundry returned no lesson content.");
  }

  const fencedContent = content.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = (fencedContent || content).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Azure AI Foundry returned no JSON lesson.");
  }

  let lesson;
  try {
    lesson = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error("Azure AI Foundry returned invalid lesson JSON.");
  }

  validateLesson(lesson, stepLimits);
  return lesson;
}

export function validateLesson(
  lesson,
  { minSteps = 2, maxSteps = 10, requireCheckQuestion = false } = {}
) {
  if (
    !lesson ||
    typeof lesson.title !== "string" ||
    !Array.isArray(lesson.steps) ||
    lesson.steps.length < minSteps ||
    lesson.steps.length > maxSteps ||
    (requireCheckQuestion && (
      typeof lesson.checkQuestion !== "string" ||
      !lesson.checkQuestion.trim() ||
      lesson.checkQuestion.length > 500
    )) ||
    (lesson.checkQuestion !== undefined && (
      typeof lesson.checkQuestion !== "string" ||
      lesson.checkQuestion.length > 500
    ))
  ) {
    throw new Error("AI model returned a lesson with an invalid structure.");
  }

  for (const step of lesson.steps) {
    if (
      !step ||
      typeof step.heading !== "string" ||
      typeof step.explanation !== "string" ||
      typeof step.boardText !== "string" ||
      step.heading.length > 160 ||
      step.explanation.length > 1800 ||
      step.boardText.length > 1000
    ) {
      throw new Error("AI model returned an invalid lesson step.");
    }
  }
}

export function validateDoubtContext(context) {
  const currentStep = context?.currentStep;
  if (
    !context ||
    typeof context.title !== "string" ||
    context.title.length > 160 ||
    !Number.isInteger(context.stepNumber) ||
    !Number.isInteger(context.totalSteps) ||
    context.stepNumber < 1 ||
    context.stepNumber > context.totalSteps ||
    typeof currentStep?.heading !== "string" ||
    currentStep.heading.length > 160 ||
    typeof currentStep.explanation !== "string" ||
    currentStep.explanation.length > 1800 ||
    typeof currentStep.boardText !== "string" ||
    currentStep.boardText.length > 1000
  ) {
    throw new Error("Lesson context is incomplete. Resume the lesson and try asking again.");
  }

  return {
    title: context.title,
    stepNumber: context.stepNumber,
    totalSteps: context.totalSteps,
    currentStep: {
      heading: currentStep.heading,
      explanation: currentStep.explanation,
      boardText: currentStep.boardText
    }
  };
}

export function validateCheckContext(context) {
  if (
    !context ||
    typeof context.title !== "string" ||
    context.title.length > 160 ||
    typeof context.question !== "string" ||
    !context.question.trim() ||
    context.question.length > 500 ||
    !Array.isArray(context.keyPoints) ||
    context.keyPoints.length < 1 ||
    context.keyPoints.length > 10 ||
    context.keyPoints.some((point) => typeof point !== "string" || point.length > 1000)
  ) {
    throw new Error("The teacher question or lesson notes are missing. Generate the lesson again.");
  }

  return {
    title: context.title,
    question: context.question,
    keyPoints: context.keyPoints
  };
}

async function synthesizeSpeech(text, languageCode, voiceId) {
  const result = await polly.send(new SynthesizeSpeechCommand({
    Engine: "standard",
    LanguageCode: languageCode,
    OutputFormat: "mp3",
    Text: text,
    TextType: "text",
    VoiceId: voiceId
  }));

  if (!result.AudioStream) {
    throw new Error("Polly returned no audio.");
  }

  const chunks = [];
  for await (const chunk of result.AudioStream) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("base64");
}

class RequestValidationError extends Error {}

function response(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      "Access-Control-Allow-Methods": "OPTIONS,GET,POST,PUT",
      "Content-Type": "application/json"
    },
    body: typeof body === "string" ? body : JSON.stringify(body)
  };
}
