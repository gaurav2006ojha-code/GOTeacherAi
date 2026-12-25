import { UserManager, WebStorageStateStore } from "oidc-client-ts";
import { GOTEACHER_CONFIG } from "./config.js";

const form = document.querySelector("#lesson-form");
const topicInput = document.querySelector("#topic");
const languageSelect = document.querySelector("#language");
const startButton = document.querySelector("#start-button");
const statusMessage = document.querySelector("#status-message");
const authMessage = document.querySelector("#auth-message");
const authUser = document.querySelector("#auth-user");
const signInButton = document.querySelector("#sign-in-button");
const signOutButton = document.querySelector("#sign-out-button");
const topicVoiceButton = document.querySelector("#topic-voice-button");
const topicVoiceStatus = document.querySelector("#topic-voice-status");
const classroom = document.querySelector("#classroom");
const lessonTitle = document.querySelector("#lesson-title");
const lessonState = document.querySelector("#lesson-state");
const lessonProgress = document.querySelector("#lesson-progress");
const progressFill = document.querySelector("#progress-fill");
const stepNumber = document.querySelector("#step-number");
const stepHeading = document.querySelector("#step-heading");
const boardText = document.querySelector("#board-text");
const stepExplanation = document.querySelector("#step-explanation");
const startClassButton = document.querySelector("#start-class-button");
const pauseClassButton = document.querySelector("#pause-class-button");
const previousStepButton = document.querySelector("#previous-step-button");
const nextStepButton = document.querySelector("#next-step-button");
const doubtForm = document.querySelector("#doubt-form");
const doubtInput = document.querySelector("#doubt-input");
const doubtVoiceButton = document.querySelector("#doubt-voice-button");
const doubtVoiceStatus = document.querySelector("#doubt-voice-status");
const doubtSubmitButton = document.querySelector("#doubt-submit-button");
const checkPanel = document.querySelector("#check-panel");
const checkQuestion = document.querySelector("#check-question");
const checkForm = document.querySelector("#check-form");
const checkInput = document.querySelector("#check-input");
const checkVoiceButton = document.querySelector("#check-voice-button");
const checkVoiceStatus = document.querySelector("#check-voice-status");
const checkSubmitButton = document.querySelector("#check-submit-button");
const savedClassesPanel = document.querySelector("#saved-classes-panel");
const savedClassesStatus = document.querySelector("#saved-classes-status");
const savedClassesList = document.querySelector("#saved-classes-list");
const exportPdfButton = document.querySelector("#export-pdf-button");
const conversationPanel = document.querySelector("#conversation-panel");
const conversationList = document.querySelector("#conversation-list");
const printNotes = document.querySelector("#print-notes");
let activeLesson;
let activeStepIndex = 0;
let activeClassId;
let activeClassLesson;
let activeClassLanguage;
let activeTurns = [];
let classSaveTimer;
let classSaveQueue = Promise.resolve();
const knownClassIds = new Set();
let activeAudio;
let activeBoardText = "";
let activeBoardTokens = [];
let narrationStarted = false;
let narrationActive = false;
let activeLessonMode = "lesson";
let resumeAfterDoubt;
let recognition;
let lessonPlaybackComplete = false;
const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;

const redirectUri = `${window.location.origin}/`;
const userManager = new UserManager({
  authority: GOTEACHER_CONFIG.cognito.authority,
  client_id: GOTEACHER_CONFIG.cognito.clientId,
  redirect_uri: redirectUri,
  post_logout_redirect_uri: redirectUri,
  response_type: "code",
  scope: "openid email",
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
  automaticSilentRenew: false,
  monitorSession: false
});

signInButton.addEventListener("click", async () => {
  signInButton.disabled = true;
  try {
    await userManager.signinRedirect();
  } catch (error) {
    signInButton.disabled = false;
    setAuthMessage(error.message || "Could not start sign-in. Please try again.", true);
  }
});

signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try {
    await userManager.removeUser();
    const logoutUrl = new URL(`${GOTEACHER_CONFIG.cognito.domain}/logout`);
    logoutUrl.searchParams.set("client_id", GOTEACHER_CONFIG.cognito.clientId);
    logoutUrl.searchParams.set("logout_uri", redirectUri);
    window.location.assign(logoutUrl);
  } catch (error) {
    signOutButton.disabled = false;
    setAuthMessage(error.message || "Could not sign out. Please try again.", true);
  }
});

topicVoiceButton.addEventListener("click", () => {
  captureVoiceInput(topicInput, topicVoiceButton, topicVoiceStatus);
});

doubtVoiceButton.addEventListener("click", () => {
  captureVoiceInput(doubtInput, doubtVoiceButton, doubtVoiceStatus);
});

checkVoiceButton.addEventListener("click", () => {
  captureVoiceInput(checkInput, checkVoiceButton, checkVoiceStatus);
});

startClassButton.addEventListener("click", async () => {
  if (!activeLesson) {
    return;
  }

  if (lessonPlaybackComplete) {
    activeStepIndex = 0;
    lessonPlaybackComplete = false;
    activeAudio = null;
    renderCurrentStep();
  }

  narrationStarted = true;
  narrationActive = true;
  startClassButton.hidden = true;
  pauseClassButton.hidden = false;
  lessonState.textContent = "Teacher speaking";
  setStatus("Your teacher is teaching the lesson…");
  await playCurrentStep();
});

pauseClassButton.addEventListener("click", () => {
  narrationActive = false;
  activeAudio?.pause();
  pauseClassButton.hidden = true;
  startClassButton.hidden = false;
  startClassButton.textContent = "Resume class";
  lessonState.textContent = "Class paused";
  setStatus("Class paused. Resume when you are ready.");
});

previousStepButton.addEventListener("click", () => changeLessonStep(-1));
nextStepButton.addEventListener("click", () => changeLessonStep(1));
exportPdfButton.addEventListener("click", printClassNotes);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const topic = topicInput.value.trim();

  let user;
  try {
    user = await userManager.getUser();
  } catch (error) {
    requireSignIn(error.message || "Could not verify your sign-in. Please sign in again.", true);
    return;
  }
  if (!user || user.expired || !user.id_token) {
    requireSignIn("Your sign-in session has expired. Sign in again to continue.", true);
    return;
  }

  if (!topic) {
    topicInput.focus();
    return;
  }

  recognition?.stop();
  activeAudio?.pause();
  activeAudio = null;
  narrationActive = false;
  narrationStarted = false;
  resumeAfterDoubt = undefined;
  setLoading(true);
  setStatus("Your teacher is preparing the lesson…");
  classroom.hidden = true;

  try {
    const result = await requestLesson({ topic, language: languageSelect.value }, user.id_token);
    renderLesson(result);
  } catch (error) {
    setStatus(error.message || "Could not reach the lesson service. Please try again.", true);
  } finally {
    setLoading(false);
  }
});

startClassButton.textContent = "▶ Start class & listen";

doubtForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = doubtInput.value.trim();
  if (!question || !activeLesson || activeLessonMode === "doubt") {
    doubtInput.focus();
    return;
  }

  let user;
  try {
    user = await userManager.getUser();
  } catch (error) {
    requireSignIn(error.message || "Could not verify your sign-in. Please sign in again.", true);
    return;
  }
  if (!user || user.expired || !user.id_token) {
    requireSignIn("Your sign-in session has expired. Sign in again to continue.", true);
    return;
  }

  resumeAfterDoubt = {
    lesson: activeLesson,
    stepIndex: activeStepIndex,
    narrationStarted,
    wasNarrating: narrationActive,
    lessonPlaybackComplete
  };
  narrationActive = false;
  activeAudio?.pause();
  recognition?.stop();
  doubtSubmitButton.disabled = true;
  setStatus("Your teacher is checking the current step and preparing an answer…");

  try {
    const result = await requestLesson({
      topic: question,
      language: languageSelect.value,
      mode: "doubt",
      context: {
        title: activeLesson.title,
        stepNumber: activeStepIndex + 1,
        totalSteps: activeLesson.steps.length,
        currentStep: {
          heading: activeLesson.steps[activeStepIndex].heading,
          explanation: activeLesson.steps[activeStepIndex].explanation,
          boardText: activeLesson.steps[activeStepIndex].boardText
        }
      }
    }, user.id_token);
    await recordClassTurn({ kind: "doubt", question, answer: result });
    renderLesson(result, { mode: "doubt" });
    setStatus("Your doubt is ready. Hear the answer and your teacher will return to the paused lesson.");
    doubtInput.value = "";
  } catch (error) {
    const savedLesson = resumeAfterDoubt;
    resumeAfterDoubt = undefined;
    setStatus(error.message || "Could not answer that doubt. Please try again.", true);
    if (savedLesson?.wasNarrating) {
      narrationActive = true;
      pauseClassButton.hidden = false;
      startClassButton.hidden = true;
      lessonState.textContent = "Teacher speaking";
      void playCurrentStep();
    }
  } finally {
    doubtSubmitButton.disabled = false;
  }
});

checkForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const answer = checkInput.value.trim();
  if (!answer || !activeLesson || !activeLesson.checkQuestion) {
    checkInput.focus();
    return;
  }

  let user;
  try {
    user = await userManager.getUser();
  } catch (error) {
    requireSignIn(error.message || "Could not verify your sign-in. Please sign in again.", true);
    return;
  }
  if (!user || user.expired || !user.id_token) {
    requireSignIn("Your sign-in session has expired. Sign in again to continue.", true);
    return;
  }

  recognition?.stop();
  checkSubmitButton.disabled = true;
  setStatus("Your teacher is reviewing your answer…");

  try {
    const question = activeLesson.checkQuestion;
    const result = await requestLesson({
      topic: answer,
      language: languageSelect.value,
      mode: "check",
      context: {
        title: activeLesson.title,
        question: activeLesson.checkQuestion,
        keyPoints: activeLesson.steps.map((step) => step.boardText)
      }
    }, user.id_token);
    await recordClassTurn({ kind: "answer", question, studentAnswer: answer, answer: result });
    renderLesson(result, { mode: "feedback" });
    setStatus("Your teacher's feedback is ready. Listen to the explanation.");
    checkInput.value = "";
  } catch (error) {
    setStatus(error.message || "Could not check that answer. Please try again.", true);
  } finally {
    checkSubmitButton.disabled = false;
  }
});

async function requestLesson(payload, accessToken) {
  return apiRequest("/lesson", { method: "POST", body: payload, accessToken });
}

async function apiRequest(path, { method = "GET", body, accessToken } = {}) {
  const apiUrl = GOTEACHER_CONFIG.apiUrl;
  if (!apiUrl) {
    throw new Error("The classroom service is not connected. Configure its API URL after deploying the AWS backend.");
  }

  let token = accessToken;
  if (!token) {
    const user = await userManager.getUser();
    if (!user || user.expired || !user.id_token) {
      throw new Error("Your sign-in session has expired. Sign in again to continue.");
    }
    token = user.id_token;
  }

  const response = await fetch(`${apiUrl.replace(/\/+$/, "")}${path}`, {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  let result = {};
  const responseText = await response.text();
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error("The classroom service returned an unreadable response. Please try again.");
    }
  }
  if (!response.ok) {
    throw new Error(result.error || "The classroom service could not complete that request.");
  }
  return result;
}

function classSnapshot() {
  return {
    lesson: {
      title: activeClassLesson.title,
      ...(typeof activeClassLesson.checkQuestion === "string"
        ? { checkQuestion: activeClassLesson.checkQuestion }
        : {}),
      steps: activeClassLesson.steps.map(({ heading, explanation, boardText }) => ({
        heading,
        explanation,
        boardText
      }))
    },
    language: activeClassLanguage,
    currentStepIndex: activeStepIndex,
    status: lessonPlaybackComplete ? "completed" : "in_progress"
  };
}

function queueClassSave(snapshot, classId) {
  const save = classSaveQueue.catch(() => {}).then(async () => {
    const result = await apiRequest(`/classes/${encodeURIComponent(classId)}`, {
      method: "PUT",
      body: snapshot
    });
    const isNewClass = !knownClassIds.has(classId);
    knownClassIds.add(classId);
    savedClassesStatus.textContent = "Saved to your account";
    if (isNewClass) {
      await loadSavedClasses();
    }
    return result;
  });
  classSaveQueue = save;
  return save;
}

function scheduleClassSave() {
  if (!activeClassId || !activeClassLesson || activeLessonMode !== "lesson") {
    return;
  }
  window.clearTimeout(classSaveTimer);
  const snapshot = classSnapshot();
  const classId = activeClassId;
  classSaveTimer = window.setTimeout(() => {
    void queueClassSave(snapshot, classId).catch((error) => {
      savedClassesStatus.textContent = error.message || "Could not save this class.";
    });
  }, 350);
}

async function saveActiveClassNow() {
  if (!activeClassId || !activeClassLesson || activeLessonMode !== "lesson") {
    return;
  }
  window.clearTimeout(classSaveTimer);
  return queueClassSave(classSnapshot(), activeClassId);
}

async function loadSavedClasses() {
  savedClassesPanel.hidden = false;
  savedClassesStatus.textContent = "Loading…";
  try {
    const result = await apiRequest("/classes");
    const savedClasses = Array.isArray(result.classes) ? result.classes : [];
    knownClassIds.clear();
    savedClasses.forEach((savedClass) => knownClassIds.add(savedClass.classId));
    savedClassesList.replaceChildren();
    if (savedClasses.length === 0) {
      savedClassesStatus.textContent = "";
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "saved-classes-empty";
      emptyMessage.textContent = "Your lessons will appear here after you start learning.";
      savedClassesList.append(emptyMessage);
      return;
    }

    savedClassesStatus.textContent = `${savedClasses.length} saved`;
    savedClasses.forEach((savedClass) => {
      const card = document.createElement("article");
      card.className = "saved-class-card";
      const details = document.createElement("div");
      const title = document.createElement("h3");
      title.textContent = savedClass.title || "Untitled class";
      const metadata = document.createElement("p");
      const updatedAt = new Date(savedClass.updatedAt);
      const dateLabel = Number.isNaN(updatedAt.valueOf())
        ? "Saved class"
        : `Updated ${updatedAt.toLocaleDateString()}`;
      metadata.textContent = `${savedClass.language || "Class"} · ${dateLabel}`;
      details.append(title, metadata);
      const openButton = document.createElement("button");
      openButton.className = "class-control";
      openButton.type = "button";
      openButton.textContent = "Open class";
      openButton.addEventListener("click", async () => {
        openButton.disabled = true;
        savedClassesStatus.textContent = "Opening class…";
        try {
          await openSavedClass(savedClass.classId);
        } catch (error) {
          savedClassesStatus.textContent = error.message || "Could not open this class.";
        } finally {
          openButton.disabled = false;
        }
      });
      card.append(details, openButton);
      savedClassesList.append(card);
    });
  } catch (error) {
    savedClassesStatus.textContent = error.message || "Could not load saved classes.";
    savedClassesList.replaceChildren();
  }
}

async function openSavedClass(classId) {
  narrationActive = false;
  activeAudio?.pause();
  activeAudio = null;
  try {
    await saveActiveClassNow();
  } catch (error) {
    savedClassesStatus.textContent = error.message || "Could not save the class you are leaving.";
  }
  const savedClass = await apiRequest(`/classes/${encodeURIComponent(classId)}`);
  let audioSteps = [];
  let audioMessage = "";
  try {
    const narration = await apiRequest(`/classes/${encodeURIComponent(classId)}/narration`, {
      method: "POST"
    });
    audioSteps = Array.isArray(narration.steps) ? narration.steps : [];
  } catch (error) {
    audioMessage = error.message || "Speech could not be regenerated.";
  }

  window.clearTimeout(classSaveTimer);
  activeAudio?.pause();
  activeAudio = null;
  narrationActive = false;
  narrationStarted = false;
  resumeAfterDoubt = undefined;
  activeClassId = savedClass.classId;
  activeClassLesson = savedClass.lesson;
  activeClassLanguage = savedClass.language;
  activeTurns = Array.isArray(savedClass.turns) ? savedClass.turns : [];
  activeLesson = {
    ...savedClass.lesson,
    steps: savedClass.lesson.steps.map((step, index) => ({
      ...step,
      audioBase64: audioSteps[index]?.audioBase64 || ""
    }))
  };
  activeLessonMode = "lesson";
  activeStepIndex = Math.min(savedClass.currentStepIndex || 0, activeLesson.steps.length - 1);
  lessonPlaybackComplete = savedClass.status === "completed";
  languageSelect.value = savedClass.language;
  lessonTitle.textContent = activeLesson.title;
  startClassButton.hidden = false;
  startClassButton.textContent = lessonPlaybackComplete ? "Replay full class" : "▶ Resume class & listen";
  pauseClassButton.hidden = true;
  lessonState.textContent = lessonPlaybackComplete ? "Class complete" : "Class restored";
  doubtForm.hidden = false;
  checkPanel.hidden = !lessonPlaybackComplete;
  if (lessonPlaybackComplete && activeLesson.checkQuestion) {
    checkQuestion.textContent = activeLesson.checkQuestion;
  }
  renderConversation();
  renderCurrentStep();
  classroom.hidden = false;
  classroom.scrollIntoView({ behavior: "smooth", block: "start" });
  setStatus(audioMessage
    ? `Class restored. ${audioMessage} You can still read the saved notes.`
    : "Class restored. Continue from your saved step or ask a follow-up doubt.");
  savedClassesStatus.textContent = audioMessage ? "Speech unavailable" : "Class opened";
}

async function recordClassTurn(turn) {
  const localTurn = { ...turn, createdAt: new Date().toISOString() };
  try {
    await saveActiveClassNow();
    const result = await apiRequest(`/classes/${encodeURIComponent(activeClassId)}/turns`, {
      method: "POST",
      body: turn
    });
    activeTurns.push(result.turn);
    savedClassesStatus.textContent = "Conversation saved";
  } catch (error) {
    activeTurns.push(localTurn);
    savedClassesStatus.textContent = `Conversation not saved: ${error.message || "Please try again."}`;
  }
  renderConversation();
}

function renderConversation() {
  conversationList.replaceChildren();
  conversationPanel.hidden = activeTurns.length === 0;
  activeTurns.forEach((turn) => {
    const card = document.createElement("article");
    card.className = "conversation-card";
    const label = document.createElement("p");
    label.className = "conversation-label";
    label.textContent = turn.kind === "answer" ? "Your answer" : "Your doubt";
    const question = document.createElement("p");
    question.className = "conversation-question";
    question.textContent = turn.question;
    card.append(label, question);
    if (turn.studentAnswer) {
      const studentAnswer = document.createElement("p");
      studentAnswer.className = "conversation-student-answer";
      studentAnswer.textContent = `Your response: ${turn.studentAnswer}`;
      card.append(studentAnswer);
    }
    const teacherLabel = document.createElement("p");
    teacherLabel.className = "conversation-teacher-label";
    teacherLabel.textContent = "Teacher's explanation";
    card.append(teacherLabel);
    turn.answer.steps.forEach((step) => {
      const answerStep = document.createElement("div");
      answerStep.className = "conversation-answer-step";
      const heading = document.createElement("h4");
      heading.textContent = step.heading;
      const board = document.createElement("pre");
      board.textContent = step.boardText;
      const explanation = document.createElement("p");
      explanation.textContent = step.explanation;
      answerStep.append(heading, board, explanation);
      card.append(answerStep);
    });
    conversationList.append(card);
  });
}

function printClassNotes() {
  if (!activeClassLesson) {
    return;
  }
  printNotes.replaceChildren();
  const title = document.createElement("h1");
  title.textContent = activeClassLesson.title;
  const subtitle = document.createElement("p");
  subtitle.className = "print-subtitle";
  subtitle.textContent = "GoTeacherAI class notes";
  printNotes.append(subtitle, title);
  activeClassLesson.steps.forEach((step, index) => {
    const section = document.createElement("section");
    section.className = "print-step";
    const heading = document.createElement("h2");
    heading.textContent = `Step ${index + 1}: ${step.heading}`;
    const board = document.createElement("pre");
    board.textContent = step.boardText;
    const explanation = document.createElement("p");
    explanation.textContent = step.explanation;
    section.append(heading, board, explanation);
    printNotes.append(section);
  });
  activeTurns.forEach((turn) => {
    const section = document.createElement("section");
    section.className = "print-step";
    const heading = document.createElement("h2");
    heading.textContent = turn.kind === "answer" ? "Knowledge check" : "Class doubt";
    const question = document.createElement("p");
    question.textContent = `${turn.kind === "answer" ? "Question" : "Your question"}: ${turn.question}`;
    section.append(heading, question);
    if (turn.studentAnswer) {
      const studentAnswer = document.createElement("p");
      studentAnswer.textContent = `Your answer: ${turn.studentAnswer}`;
      section.append(studentAnswer);
    }
    turn.answer.steps.forEach((step) => {
      const answerHeading = document.createElement("h3");
      answerHeading.textContent = step.heading;
      const board = document.createElement("pre");
      board.textContent = step.boardText;
      const explanation = document.createElement("p");
      explanation.textContent = step.explanation;
      section.append(answerHeading, board, explanation);
    });
    printNotes.append(section);
  });
  printNotes.hidden = false;
  window.addEventListener("afterprint", () => {
    printNotes.hidden = true;
  }, { once: true });
  window.print();
}

function renderLesson(lesson, { mode = "lesson" } = {}) {
  activeAudio?.pause();
  activeAudio = null;
  if (mode === "lesson") {
    void saveActiveClassNow().catch((error) => {
      savedClassesStatus.textContent = error.message || "Could not save the previous class.";
    });
    activeClassId = crypto.randomUUID();
    activeClassLesson = lesson;
    activeClassLanguage = languageSelect.value;
    activeTurns = [];
    renderConversation();
    savedClassesStatus.textContent = "Saving your class…";
  }
  activeLesson = lesson;
  activeLessonMode = mode;
  activeStepIndex = 0;
  narrationStarted = false;
  narrationActive = false;
  lessonPlaybackComplete = false;
  lessonTitle.textContent = mode === "doubt"
    ? `Doubt: ${lesson.title}`
    : mode === "feedback" ? `Answer feedback: ${lesson.title}` : lesson.title;
  startClassButton.hidden = false;
  startClassButton.textContent = mode === "doubt"
    ? "▶ Hear doubt answer"
    : mode === "feedback" ? "▶ Hear feedback" : "▶ Start class & listen";
  pauseClassButton.hidden = true;
  lessonState.textContent = mode === "doubt"
    ? "Doubt answer ready"
    : mode === "feedback" ? "Feedback ready" : "Teacher ready";
  doubtForm.hidden = mode !== "lesson";
  checkPanel.hidden = true;
  renderCurrentStep();
  classroom.hidden = false;
  classroom.scrollIntoView({ behavior: "smooth", block: "start" });
  if (mode === "lesson") {
    setStatus("Lesson ready. Select Start class & listen to hear your teacher teach each step.");
  }
}

function renderCurrentStep() {
  const step = activeLesson.steps[activeStepIndex];
  const currentStep = activeStepIndex + 1;
  stepNumber.textContent = String(currentStep);
  stepHeading.textContent = step.heading;
  activeBoardText = step.boardText;
  activeBoardTokens = activeBoardText.match(/\S+\s*/gu) || [];
  boardText.textContent = "";
  stepExplanation.textContent = step.explanation;
  lessonProgress.textContent = `Step ${currentStep} of ${activeLesson.steps.length}`;
  progressFill.style.width = `${(currentStep / activeLesson.steps.length) * 100}%`;
  previousStepButton.disabled = activeStepIndex === 0;
  nextStepButton.disabled = currentStep === activeLesson.steps.length;
  boardText.classList.remove("board-reveal");
  void boardText.offsetWidth;
  boardText.classList.add("board-reveal");
  scheduleClassSave();
}

function changeLessonStep(direction) {
  if (!activeLesson) {
    return;
  }

  const nextIndex = activeStepIndex + direction;
  if (nextIndex < 0 || nextIndex >= activeLesson.steps.length) {
    return;
  }

  activeAudio?.pause();
  activeAudio = null;
  lessonPlaybackComplete = false;
  activeStepIndex = nextIndex;
  renderCurrentStep();

  if (narrationStarted) {
    narrationActive = true;
    startClassButton.hidden = true;
    pauseClassButton.hidden = false;
    lessonState.textContent = "Teacher speaking";
    void playCurrentStep();
  }
}

async function playCurrentStep() {
  const step = activeLesson.steps[activeStepIndex];
  if (!step.audioBase64) {
    narrationActive = false;
    pauseClassButton.hidden = true;
    startClassButton.hidden = false;
    lessonState.textContent = "Audio unavailable";
    setStatus("Audio for this step is unavailable. Try generating the lesson again.", true);
    return;
  }

  if (!activeAudio) {
    const audio = new Audio(`data:audio/mpeg;base64,${step.audioBase64}`);
    activeAudio = audio;
    audio.addEventListener("timeupdate", () => revealBoardAsSpoken(audio));
    audio.addEventListener("loadedmetadata", () => revealBoardAsSpoken(audio));
    audio.addEventListener("ended", () => {
      if (activeAudio !== audio || !narrationActive) {
        return;
      }

      boardText.textContent = activeBoardText;
      activeAudio = null;
      if (activeStepIndex + 1 < activeLesson.steps.length) {
        activeStepIndex += 1;
        renderCurrentStep();
        void playCurrentStep();
      } else if (activeLessonMode === "doubt" && resumeAfterDoubt) {
        restoreLessonAfterDoubt();
      } else {
        narrationActive = false;
        lessonPlaybackComplete = true;
        scheduleClassSave();
        pauseClassButton.hidden = true;
        startClassButton.hidden = false;
        startClassButton.textContent = activeLessonMode === "feedback" ? "Replay feedback" : "Replay full class";
        if (activeLessonMode === "lesson" && activeLesson.checkQuestion) {
          checkQuestion.textContent = activeLesson.checkQuestion;
          checkPanel.hidden = false;
        }
        lessonState.textContent = activeLessonMode === "feedback" ? "Feedback complete" : "Class complete";
        setStatus(activeLessonMode === "feedback"
          ? "Feedback complete. You can ask your teacher another topic."
          : "Class complete. Your teacher has a question for you.");
      }
    });
  }

  const audio = activeAudio;
  try {
    await audio.play();
  } catch (error) {
    if (activeAudio !== audio) {
      return;
    }
    narrationActive = false;
    pauseClassButton.hidden = true;
    startClassButton.hidden = false;
    startClassButton.textContent = "Try audio again";
    lessonState.textContent = "Audio paused";
    setStatus("Your lesson is ready, but the browser could not start audio. Select Try audio again.", true);
  }
}

function revealBoardAsSpoken(audio) {
  if (
    activeAudio !== audio ||
    !Number.isFinite(audio.duration) ||
    audio.duration <= 0 ||
    activeBoardTokens.length === 0
  ) {
    return;
  }

  const progress = Math.min(1, audio.currentTime / audio.duration);
  const visibleTokens = Math.ceil(activeBoardTokens.length * progress);
  boardText.textContent = activeBoardTokens.slice(0, visibleTokens).join("");
}

function restoreLessonAfterDoubt() {
  const savedLesson = resumeAfterDoubt;
  if (!savedLesson) {
    return;
  }

  resumeAfterDoubt = undefined;
  activeAudio?.pause();
  activeAudio = null;
  activeLesson = savedLesson.lesson;
  activeLessonMode = "lesson";
  activeStepIndex = savedLesson.stepIndex;
  narrationStarted = savedLesson.narrationStarted;
  narrationActive = false;
  lessonPlaybackComplete = savedLesson.lessonPlaybackComplete;
  lessonTitle.textContent = activeLesson.title;
  doubtForm.hidden = false;
  checkPanel.hidden = !savedLesson.lessonPlaybackComplete;
  if (savedLesson.lessonPlaybackComplete) {
    checkQuestion.textContent = activeLesson.checkQuestion;
  }
  renderCurrentStep();

  if (savedLesson.wasNarrating) {
    narrationActive = true;
    startClassButton.hidden = true;
    pauseClassButton.hidden = false;
    lessonState.textContent = "Teacher speaking";
    setStatus("Doubt cleared. Your teacher is resuming the lesson from this step.");
    void playCurrentStep();
    return;
  }

  startClassButton.hidden = false;
  startClassButton.textContent = savedLesson.lessonPlaybackComplete
    ? "Replay full class"
    : savedLesson.narrationStarted ? "Resume class" : "▶ Start class & listen";
  pauseClassButton.hidden = true;
  lessonState.textContent = "Doubt cleared";
  setStatus("Doubt cleared. Your teacher is back on the same step; resume when you are ready.");
}

function captureVoiceInput(input, button, status) {
  if (recognition) {
    recognition.stop();
    return;
  }
  if (!SpeechRecognitionApi) {
    status.textContent = "Voice input is not supported in this browser. You can type your question.";
    return;
  }

  const speechRecognition = new SpeechRecognitionApi();
  const originalLabel = button.textContent;
  const speechLanguage = {
    "hi-IN": "hi-IN",
    hinglish: "hi-IN",
    "en-IN": "en-IN",
    "en-US": "en-US"
  }[languageSelect.value] || "en-IN";
  let capturedSpeech = false;
  let failed = false;

  speechRecognition.lang = speechLanguage;
  speechRecognition.interimResults = false;
  speechRecognition.maxAlternatives = 1;
  recognition = speechRecognition;
  button.textContent = "Stop listening";
  button.classList.add("is-listening");
  status.textContent = "Listening now. Tap Stop listening when you have finished.";

  speechRecognition.addEventListener("result", (event) => {
    const transcript = Array.from(event.results)
      .map((result) => result[0]?.transcript || "")
      .join(" ")
      .trim();
    if (transcript) {
      input.value = [input.value.trim(), transcript].filter(Boolean).join(" ");
      capturedSpeech = true;
    }
  });
  speechRecognition.addEventListener("error", (event) => {
    failed = true;
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      status.textContent = "Microphone access is blocked. Allow it in browser settings or type your question.";
    } else if (event.error === "no-speech") {
      status.textContent = "No speech was heard. Tap the mic and try again, or type your question.";
    } else if (event.error !== "aborted") {
      status.textContent = "Voice input stopped. You can try again or type your question.";
    }
  });
  speechRecognition.addEventListener("end", () => {
    if (recognition !== speechRecognition) {
      return;
    }
    recognition = undefined;
    button.textContent = originalLabel;
    button.classList.remove("is-listening");
    if (capturedSpeech) {
      status.textContent = "Voice captured. Review it, then send your question.";
    } else if (!failed) {
      status.textContent = "Mic is off. Type a question or tap the mic to speak.";
    }
  });

  try {
    speechRecognition.start();
  } catch (error) {
    recognition = undefined;
    button.textContent = originalLabel;
    button.classList.remove("is-listening");
    status.textContent = "Could not start the microphone. Check browser permission or type your question.";
  }
}

function setLoading(isLoading) {
  startButton.disabled = isLoading;
  startButton.querySelector("span:first-child").textContent = isLoading ? "Preparing lesson…" : "Start lesson";
}

function setStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.dataset.error = String(isError);
}

function setAuthMessage(message, isError = false) {
  authMessage.textContent = message;
  authMessage.dataset.error = String(isError);
}

async function initializeAuthentication() {
  try {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has("code") && currentUrl.searchParams.has("state")) {
      await userManager.signinCallback();
      window.history.replaceState({}, document.title, `${currentUrl.origin}${currentUrl.pathname}`);
    } else if (currentUrl.searchParams.has("error")) {
      const errorDescription = currentUrl.searchParams.get("error_description");
      throw new Error(errorDescription || currentUrl.searchParams.get("error"));
    }

    const user = await userManager.getUser();
    const signedIn = Boolean(user && !user.expired && user.id_token);
    form.hidden = !signedIn;
    authMessage.hidden = signedIn;
    signInButton.hidden = signedIn;
    signOutButton.hidden = !signedIn;
    authUser.hidden = !signedIn;
    authUser.textContent = signedIn ? user.profile?.email || "Signed in" : "";
    savedClassesPanel.hidden = !signedIn;
    if (signedIn) {
      await loadSavedClasses();
    } else {
      setAuthMessage("Sign in to start your lesson.");
    }
  } catch (error) {
    requireSignIn(error.message || "Sign-in failed. Please try again.", true);
  }
}

function requireSignIn(message, isError = false) {
  form.hidden = true;
  savedClassesPanel.hidden = true;
  authMessage.hidden = false;
  signInButton.hidden = false;
  signOutButton.hidden = true;
  authUser.hidden = true;
  setAuthMessage(message, isError);
}

initializeAuthentication();
