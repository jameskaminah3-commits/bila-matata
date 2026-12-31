// src/engine/agent.ts
//
// One chat turn: the customer's message in, Zaina's reply out. Ported from
// the TBM app's router.ts (handleZainaMessage), with the Phase 0 hardening:
//
//   I3   one turn at a time per conversation (turn-lock.ts)
//   I4   a time budget for the whole turn (turn-budget.ts)
//   C4b  a failed turn asks the customer to try again; only several failures
//        in a row hand the conversation to the team (failure-policy.ts)
//   C4c  handoffs respect staffed hours (conversations/handoff.ts)
//   C5   an M-Pesa code sent in chat is recorded against the booking
//   C6   a business over its daily model budget gets its contact line
//   I15  telemetry for every turn (telemetry.ts)
//
// The engine knows nothing about any one business: the business's connector
// supplies its instructions, tools and team alerts.
//
// GEMINI 3.X NOTE: the API attaches a thoughtSignature to every functionCall
// part and rejects a follow-up that omits it, so the model's raw content is
// pushed back verbatim rather than rebuilt from the functionCalls accessor.

import { STUDIO } from "../studio/brand.ts";
import { getBookingSettings, paymentOptionsOf } from "../booking/settings.ts";
import { GoogleGenAI, type Content } from "@google/genai";
import { getSecret } from "../businesses/secrets.ts";
import { getBusinessSettings, replyRulesFor } from "../businesses/settings.ts";
import { connectorFor } from "../connectors/registry.ts";
import type { BusinessConnector } from "../connectors/types.ts";
import type { Business, ChatLanguage, ChatMedia, ChatSession } from "../db/schema.ts";
import { inBusiness, runForBusiness } from "../db/tenant.ts";
import { requestHandoff } from "../conversations/handoff.ts";
import {
  appendEvent,
  getSession,
  hasCustomerMessages,
  recentHistory,
  recentZainaReplies,
  setConsecutiveFailures,
  setSessionLanguage,
  whatsappNumberLine,
} from "../conversations/store.ts";
import { alertTeam, type AlertEvent } from "../conversations/team-alerts.ts";
import { businessDay, claimCapAlert, isOverCap, modelForUsage, recordUsage, usageOn } from "../gateway/spend-cap.ts";
import { runSearchKnowledge, SEARCH_KNOWLEDGE } from "../knowledge/tool.ts";
import { GET_PRICES, runGetPrices } from "../prices/tool.ts";
import { withConciergeGuidance } from "./concierge.ts";
import { extrasFor, linksIn } from "./extras.ts";
import { afterFailedTurn } from "./failure-policy.ts";
import { buildHistory, MAX_EVENTS } from "./history.ts";
import { withServerIdempotencyKey } from "./idempotency.ts";
import { languageAfter } from "./language.ts";
import { texts } from "./messages.ts";
import { findMpesaCodes, mentionsPayment } from "./mpesa-codes.ts";
import { redactCardNumbers } from "./redaction.ts";
import {
  appendMissingCustomerLink,
  collectCustomerLinks,
  composeCustomerReply,
  paymentDetailsFromToolResult,
  paymentNumbersIn,
  paymentRecoveryMessage,
  redactMediaUrlsDeep,
  replaceMediaUrls,
  sanitizeModelText,
  type CustomerLink,
  type PaymentDetails,
} from "./reply-policy.ts";
import { recordTurn, TurnRecorder, usageFromResponse, type ModelPrices, type TurnOutcome } from "./telemetry.ts";
import { textArg } from "./tool-args.ts";
import { ESCALATE_TO_HUMAN, isReadOnlyTool, toolDeclarationsFor, TYPES_WITH_OWN_CONNECTOR } from "./tool-sets.ts";
import { acquireTurnLock, releaseTurnLock } from "./turn-lock.ts";
import { createTurnBudget, isBudgetError, TurnTimeoutError, type TurnBudget } from "./turn-budget.ts";
import { turnContext } from "./turn-context.ts";

const MAX_TOOL_ROUNDS = 6;
const MAX_ATTEMPTS = 3;
/** A model call isn't started with less time than this left in the turn. */
const MIN_MODEL_CALL_MS = 3_000;
/** The session lease outlives the turn budget by this much, for tools and replies. */
const LOCK_GRACE_MS = 20_000;

export type EngineOptions = {
  ai: GoogleGenAI;
  model: string;
  /** A cheaper model used once a business has used saverAtShare of its daily budget (null: never). */
  saverModel?: string | null;
  /** The share of the daily budget at which the saver model takes over (0.8 = 80%). */
  saverAtShare?: number;
  turnBudgetMs: number;
  prices: ModelPrices | null;
  /** How much the model thinks before answering (PlatformConfig.thinking); unset: the model's own default. */
  thinking?: string | null;
};

/** Models that refused a thinking setting: they're called without one from then on. */
const thinkingRefused = new Set<string>();

/**
 * The thinking setting for a model, where it takes one: a receptionist answers
 * in seconds, so the model thinks briefly rather than at length (the families
 * name it differently). Null: send nothing, the model's own default.
 */
export function thinkingConfigFor(model: string, level: string | null | undefined): Record<string, unknown> | null {
  if (!level || level === "off" || thinkingRefused.has(model)) return null;
  if (/gemini-[3-9]/.test(model)) return { thinkingConfig: { thinkingLevel: level } };
  if (/gemini-2\.5-flash/.test(model)) return { thinkingConfig: { thinkingBudget: level === "minimal" ? 0 : level === "low" ? 512 : level === "medium" ? 2048 : 8192 } };
  return null;
}

/** True when a model refused the thinking setting (it's then dropped for that model and the call made again). */
export function refusedThinking(model: string, error: unknown, sent: boolean): boolean {
  if (!sent || statusOf(error) !== 400 || !/thinking/i.test(String((error as Error)?.message ?? error))) return false;
  console.warn(`[engine] ${model} doesn't take a thinking setting: calling it without one`);
  thinkingRefused.add(model);
  return true;
}

export type ChatReply =
  | { status: "ok"; reply: string; escalated?: boolean }
  | { status: "human_managed" }
  | { status: "busy"; reply: string }
  | { status: "error"; error: string; message: string };

type TurnResult = { reply: ChatReply; outcome: TurnOutcome; error?: unknown };

function queue(label: string, task: Promise<unknown>) {
  task.catch((error) => console.error(`[engine] ${label} failed:`, error));
}

/** The business's connector and its people hear about an event; never holds up the reply. */
function alert(business: Business, label: string, event: AlertEvent) {
  queue(label, alertTeam(business, event));
}

type TurnInput = {
  business: Business;
  sessionId: string;
  message: string;
  options: EngineOptions;
  /** Photos, voice notes or documents that came with the message (WhatsApp). */
  media?: ChatMedia[];
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A business can bring its own model key (secret "gemini_api_key"); others
// use the platform's. Clients are kept per key.
const clients = new Map<string, GoogleGenAI>();
async function modelClientFor(business: Business, fallback: GoogleGenAI): Promise<GoogleGenAI> {
  const key = await getSecret(business.id, "gemini_api_key").catch((error) => {
    console.error(`[engine] reading ${business.id}'s model key failed; using the platform's:`, error.message);
    return null;
  });
  if (!key) return fallback;
  let client = clients.get(key);
  if (!client) {
    client = new GoogleGenAI({ apiKey: key });
    clients.set(key, client);
  }
  return client;
}

/** The HTTP status in a model SDK error; its shape varies by error type. */
function statusOf(error: any): number | undefined {
  const status = error?.status ?? error?.code ?? error?.error?.code ?? error?.response?.status;
  return typeof status === "number" ? status : undefined;
}

// Personal details are masked in stored tool calls; the links the next turn
// must be able to reuse are kept.
function maskPII(value: any): any {
  if (!value || typeof value !== "object") return value;
  const out: any = Array.isArray(value) ? [...value] : { ...value };
  for (const key of Object.keys(out)) {
    if ((key === "public_url" || key === "payment_link" || key === "order_link") && typeof out[key] === "string") continue;
    if (/phone|email|card|token|secret|link|key/i.test(key) && typeof out[key] === "string") {
      out[key] = "***masked***";
    } else if (typeof out[key] === "object") {
      out[key] = maskPII(out[key]);
    }
  }
  return out;
}

/**
 * Handles one customer message. Never throws: whatever happens, the customer
 * gets a reply and the turn is measured.
 */
export async function handleChatTurn(input: TurnInput): Promise<ChatReply> {
  return runForBusiness(input.business.id, () => handleScopedTurn(input));
}

async function handleScopedTurn(input: TurnInput): Promise<ChatReply> {
  const recorder = new TurnRecorder();
  let result: TurnResult;
  let contactLine = "";
  try {
    const connector = await connectorFor(input.business);
    contactLine = await connector.contactLine(input.business);
    result = await runTurn(input, connector, recorder);
  } catch (error) {
    console.error("[engine] turn failed:", error);
    result = {
      reply: {
        status: "error",
        error: "routing_failure",
        message: `Something went wrong on my side. Please try again${contactLine ? `, or reach us: ${contactLine}` : ""}.`,
      },
      outcome: "error",
      error,
    };
  }

  const metrics = recorder.finish(result.outcome, result.error);
  // A chat this business doesn't have is measured without a link to it.
  const found = !(result.reply.status === "error" && result.reply.error === "session_not_found");
  try {
    await recordTurn(input.business.id, found ? input.sessionId : null, metrics);
    if (metrics.inputTokens > 0 || metrics.outputTokens > 0) {
      await recordUsage(input.business.id, businessDay(input.business.timeZone), metrics);
    }
  } catch (error) {
    console.error("[engine] recording telemetry failed:", error);
  }
  return result.reply;
}

async function runTurn(input: TurnInput, connector: BusinessConnector, recorder: TurnRecorder): Promise<TurnResult> {
  const { business, sessionId, message } = input;
  const session = await getSession(sessionId);
  if (!session || session.businessId !== business.id) {
    return { reply: { status: "error", error: "session_not_found", message: "Session not found." }, outcome: "error" };
  }

  // Staff are handling the chat: keep the message for them; Zaina stays quiet.
  if (session.managedBy !== "AI") {
    await appendEvent({ businessId: business.id, sessionId, actor: "USER", content: message, media: input.media });
    alert(business, "customer-replied alert", { kind: "customer-replied", sessionId, preview: redactCardNumbers(message).slice(0, 140) });
    return { reply: { status: "human_managed" }, outcome: "human_managed" };
  }

  const lockId = await acquireTurnLock(sessionId, input.options.turnBudgetMs + LOCK_GRACE_MS);
  if (!lockId) return { reply: { status: "busy", reply: texts(session.language).busy }, outcome: "busy" };
  try {
    return await runLockedTurn(input, connector, recorder, session);
  } finally {
    await releaseTurnLock(sessionId, lockId).catch((error) => {
      console.error("[engine] releasing the turn lock failed:", error);
    });
  }
}

async function runLockedTurn(input: TurnInput, connector: BusinessConnector, recorder: TurnRecorder, session: ChatSession): Promise<TurnResult> {
  const { business, sessionId, message, options } = input;
  const { consecutiveFailures } = session;
  const say = async (text: string) => {
    await appendEvent({ businessId: business.id, sessionId, actor: "ZAINA_REASONING", content: text });
  };

  const isFirstMessage = !(await hasCustomerMessages(sessionId));
  await appendEvent({ businessId: business.id, sessionId, actor: "USER", content: message, media: input.media });
  if (isFirstMessage) {
    alert(business, "conversation-started alert", {
      kind: "conversation-started",
      sessionId,
      firstMessage: redactCardNumbers(message),
    });
  }

  // The customer's language decides the fixed texts the server adds.
  const language = languageAfter(message, session.language);
  if (language !== session.language) await setSessionLanguage(sessionId, language);
  // Whether a tool's fixed reply (tell_customer) ends the turn as it is. In a
  // Swahili chat a connector's English reply goes back to the model to pass
  // on in Swahili; the engine's handoff replies are already in the language.
  const endsTurn = (toolName: string, result: any) =>
    typeof result?.tell_customer === "string" && result.tell_customer.trim().length > 0
    && (language === "en" || toolName === ESCALATE_TO_HUMAN);

  // C5: an M-Pesa code for this chat's booking is recorded, not just read.
  const paymentReply = await recordPaymentCode(business, connector, sessionId, message, language);
  if (paymentReply) {
    await say(paymentReply);
    return { reply: { status: "ok", reply: paymentReply }, outcome: "mpesa_recorded" };
  }

  // C6: once the business's model budget for the day is used, no model calls.
  const day = businessDay(business.timeZone);
  const usage = await usageOn(business.id, day);
  if (isOverCap(usage, business.dailyTokenCap)) {
    if (await claimCapAlert(business.id, day)) {
      alert(business, "spend-cap alert", {
        kind: "spend-cap",
        day,
        usedTokens: usage.inputTokens + usage.outputTokens,
        capTokens: business.dailyTokenCap ?? 0,
      });
    }
    const reply = texts(language).spendCapped(await connector.contactLine(business, language));
    await say(reply);
    return { reply: { status: "ok", reply }, outcome: "spend_capped" };
  }

  // History for the model (history.ts keeps it short). The current message is
  // already logged above; the turn's context (time, currency, language) goes
  // with it, so the instructions themselves never change.
  const historyRows = await recentHistory(sessionId, MAX_EVENTS * 2);
  const contents: Content[] = buildHistory(historyRows);
  const whatsappNumber = session.channel === "whatsapp" ? session.customerAddress : null;
  const context = { text: turnContext({ timeZone: business.timeZone, now: new Date(), currency: session.displayCurrency, language, whatsappNumber }) };
  const latest = contents.at(-1);
  if (latest?.role === "user" && !latest.parts?.some((part) => typeof part.text === "string" && part.text.startsWith("<tool_result"))) {
    latest.parts = [...(latest.parts ?? []), context];
  } else {
    contents.push({ role: "user", parts: [context] });
  }
  // Links and phone numbers the customer supplied may be echoed back to them.
  const customerTexts = historyRows
    .filter((row) => row.actor === "USER" && typeof row.content === "string")
    .map((row) => row.content as string);
  if (whatsappNumber) customerTexts.push(whatsappNumberLine(whatsappNumber));
  const customerLinks: CustomerLink[] = [];
  const turnCustomerLinks: CustomerLink[] = [];
  for (const row of historyRows) collectCustomerLinks(row.toolResponse, customerLinks);

  // Anything payable created (or replayed) in this turn. The server, not the
  // model, writes its payment link and "what happens next" steps.
  const turnPayments: PaymentDetails[] = [];
  const budget = createTurnBudget(options.turnBudgetMs);
  // The connector says where facts come from; the shared guidance says how to help well with them.
  // Then the business's own additions: its industry's playbook, and any extra tools.
  const extras = await extrasFor(business, sessionId);
  const extraTools = new Map(extras.tools.map((tool) => [tool.declaration.name!, tool]));
  // Links and payment numbers the business's own system returned this turn may be passed on as they are.
  const systemLinks: string[] = [];
  const systemNumbers: string[] = [];
  const runExtra = async (name: string, args: unknown) => {
    const tool = extraTools.get(name)!;
    const result = await tool.run(args, { business, sessionId, language });
    if (tool.trustsLinks) {
      linksIn(result, systemLinks);
      systemNumbers.push(...paymentNumbersIn(result));
    }
    return result;
  };
  const systemInstruction = withConciergeGuidance(await connector.systemPrompt(business)) + extras.prompt;
  const tools = [{ functionDeclarations: [...toolDeclarationsFor(business, connector), ...extras.tools.map((tool) => tool.declaration)] }];

  let finalText: string | null = null;
  // True when the reply is a fixed message written by a tool (tell_customer):
  // the model-output filters must not rewrite it.
  let finalTextIsServerWritten = false;
  let escalated = false;
  let callbackRequested = false;
  // Only real tool failures trigger the automatic handoff; business outcomes
  // (a stay just got booked) are answered by searching again.
  let sawFailedWrite = false;

  const ai = await modelClientFor(business, options.ai);
  // Near the daily budget, the cheaper model answers for the rest of the day.
  const model = modelForUsage(usage, business.dailyTokenCap, { primary: options.model, saver: options.saverModel ?? null, saverAtShare: options.saverAtShare ?? 0.8 });
  const callModel = (withTools: boolean) => generate({ ...options, ai, model }, budget, recorder, {
    contents,
    config: withTools ? { systemInstruction, tools } : { systemInstruction },
  });

  const escalate = async (args: any) => {
    const reason = textArg(args?.reason) || "The customer asked for a person.";
    const handoff = await requestHandoff(business, sessionId, reason, new Date(), language);
    if (handoff.status === "callback") {
      callbackRequested = true;
      return { ok: true, status: "callback_requested", tell_customer: handoff.tellCustomer };
    }
    return { ok: true, status: handoff.status };
  };

  const runToolCall = async (part: any): Promise<{ call: any; toolResponseData: any }> => {
    const call = part.functionCall;
    const startedAt = Date.now();
    try {
      // create_* tools get a server-derived idempotency key; any key the model
      // sends (for example one copied from masked history) is ignored.
      const toolArgs = withServerIdempotencyKey(call.name, call.args, sessionId);
      const toolResponseData = call.name === ESCALATE_TO_HUMAN
        ? await escalate(toolArgs)
        : call.name === SEARCH_KNOWLEDGE
          ? await runSearchKnowledge(toolArgs, { businessId: business.id, sessionId })
          : call.name === GET_PRICES && !TYPES_WITH_OWN_CONNECTOR.has(business.businessType)
            // Item pages come from the business's own catalogue: they may be passed on as they are.
            ? await runGetPrices(toolArgs, { businessId: business.id, sessionId }).then((result) => (linksIn(result, systemLinks), result))
            : extraTools.has(call.name)
              ? await runExtra(call.name, toolArgs)
              : await connector.executeTool(call.name, toolArgs, { business, sessionId });
      recorder.addTool(call.name, Date.now() - startedAt);
      return { call, toolResponseData };
    } catch (error) {
      recorder.addTool(call.name, Date.now() - startedAt);
      console.error(`[engine] tool ${call.name} failed:`, error);
      return {
        call,
        toolResponseData: {
          ok: false,
          error: "tool_execution_failed",
          message: "Do not invent a result. Apologize and offer human handoff.",
        },
      };
    }
  };

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      // The last round has no tools: the model must answer in text.
      const response: any = await callModel(round < MAX_TOOL_ROUNDS - 1);
      const modelContent = response.candidates?.[0]?.content;
      const functionCallParts = (modelContent?.parts ?? []).filter((part: any) => part.functionCall);
      if (functionCallParts.length === 0) {
        finalText = replaceMediaUrls(response.text ?? "", customerLinks.at(-1)?.url);
        break;
      }
      contents.push(modelContent);

      const canRunInParallel = functionCallParts.length > 1
        && functionCallParts.every((part: any) => isReadOnlyTool(part.functionCall?.name, connector) || extraTools.get(part.functionCall?.name)?.readOnly === true);
      const toolResults = canRunInParallel
        ? await Promise.all(functionCallParts.map(runToolCall))
        : await (async () => {
            const results: Array<{ call: any; toolResponseData: any }> = [];
            for (const part of functionCallParts) {
              const result = await runToolCall(part);
              results.push(result);
              if (endsTurn(result.call.name, result.toolResponseData)) break;
            }
            return results;
          })();

      const toolParts: any[] = [];
      for (const { call, toolResponseData } of toolResults) {
        collectCustomerLinks(toolResponseData, customerLinks);
        collectCustomerLinks(toolResponseData, turnCustomerLinks);
        const payment = paymentDetailsFromToolResult(call.name, toolResponseData);
        if (payment) turnPayments.push(payment);

        // Every tool result is kept: the next turn reuses listing and payment
        // links without searching again.
        await appendEvent({
          businessId: business.id,
          sessionId,
          actor: "SYSTEM_TOOL",
          toolName: call.name,
          toolArguments: maskPII(call.args),
          toolResponse: redactMediaUrlsDeep(maskPII(toolResponseData)),
        });

        if (
          call.name.startsWith("create_")
          && toolResponseData?.ok === false
          && (toolResponseData?.needs_human === true || toolResponseData?.error === "tool_execution_failed")
        ) {
          sawFailedWrite = true;
        }
        if (call.name === ESCALATE_TO_HUMAN && toolResponseData?.status === "escalated") escalated = true;
        // A new lead: the business's people hear of it (TBM's connector tells its own team).
        // Details given again in the same chat update its lead: the team was already told.
        if (call.name === "create_lead" && toolResponseData?.ok === true && Number.isInteger(toolResponseData.lead_id) && toolResponseData.added_to_earlier !== true && !TYPES_WITH_OWN_CONNECTOR.has(business.businessType)) {
          const who = textArg(call.args?.name) || "A customer";
          const what = textArg(call.args?.interest);
          alert(business, "lead alert", { kind: "lead", leadId: toolResponseData.lead_id, sessionId, summary: `${who}${what ? ` wants: ${what}` : " left their details"}.`.slice(0, 300) });
        }

        // A tool's fixed reply ("what's your email?") ends the turn as is.
        // In Swahili, a connector's English fixed reply goes back to the model
        // to pass on in Swahili; the engine's own (handoffs) are already in it.
        if (endsTurn(call.name, toolResponseData)) {
          finalText = toolResponseData.tell_customer;
          finalTextIsServerWritten = true;
          break;
        }
        toolParts.push({ functionResponse: { name: call.name, response: { result: redactMediaUrlsDeep(toolResponseData) } } });
      }
      if (finalText !== null) break;
      contents.push({ role: "user", parts: toolParts });
    }

    if (finalText === null) finalText = texts(language).noAnswer;
    finalText = replaceMediaUrls(finalText, customerLinks.at(-1)?.url);
    if (!finalTextIsServerWritten) {
      const rules = replyRulesFor(await getBusinessSettings(business.id));
      // And the M-Pesa details it takes payments with (Bookings → Payments), which orders paid on delivery give too.
      const takes = paymentOptionsOf(await getBookingSettings(business.id)).mpesaManual;
      const officialNumbers = [...rules.officialNumbers, ...(takes ? [takes.number, ...(takes.account ? [takes.account] : [])] : []), ...systemNumbers];
      // The studio's own Zaina gives its WhatsApp and its line for calls (src/studio/brand.ts).
      const officialPhones = business.id === STUDIO.businessId ? [...rules.officialPhones, STUDIO.whatsapp, STUDIO.phone] : rules.officialPhones;
      finalText = sanitizeModelText(finalText, { customerTexts, ...rules, officialPhones, officialNumbers, allowedUrls: systemLinks });
    }
    finalText = composeCustomerReply(finalText, turnPayments, language);
    const linkContext = /listing|property|photos?|view|see|pay|booking/i.test(message) ? customerLinks : turnCustomerLinks;
    finalText = appendMissingCustomerLink(finalText, linkContext);

    // A booking attempt that failed and ended with "let me connect you" gets a
    // real handoff, so the promise lands.
    if (sawFailedWrite && !escalated && !callbackRequested) {
      const handoff = await requestHandoff(business, sessionId, "Booking flow failed after tool errors — auto-escalated.", new Date(), language);
      if (handoff.status === "callback") {
        callbackRequested = true;
        finalText = `${finalText}\n\n${handoff.tellCustomer}`;
      } else {
        escalated = true;
      }
    }

    await say(finalText);
    if (consecutiveFailures > 0) {
      await setConsecutiveFailures(sessionId, 0);
    }
    const outcome: TurnOutcome = escalated ? "handoff" : callbackRequested ? "callback" : finalTextIsServerWritten ? "tool_reply" : "answered";
    return { reply: { status: "ok", reply: finalText, escalated: escalated || undefined }, outcome };
  } catch (error) {
    return await failedTurn({ business, sessionId, connector, error, consecutiveFailures, turnPayments, say, language });
  }
}

/** One model call, retried on busy signals while the turn has time for it. */
async function generate(
  options: EngineOptions,
  budget: TurnBudget,
  recorder: TurnRecorder,
  request: { contents: Content[]; config: Record<string, unknown> },
): Promise<any> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (!budget.hasAtLeast(MIN_MODEL_CALL_MS)) throw new TurnTimeoutError();
    const startedAt = Date.now();
    const thinking = thinkingConfigFor(options.model, options.thinking);
    try {
      const response = await options.ai.models.generateContent({
        model: options.model,
        contents: request.contents,
        config: { ...request.config, ...thinking, abortSignal: budget.signal() },
      });
      recorder.addModelCall(Date.now() - startedAt, usageFromResponse(response));
      return response;
    } catch (error) {
      recorder.addModelCall(Date.now() - startedAt);
      if (isBudgetError(error) || budget.expired()) throw new TurnTimeoutError();
      if (refusedThinking(options.model, error, Boolean(thinking))) {
        attempt -= 1;
        continue;
      }
      const status = statusOf(error);
      const transient = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      // Back off 1 s, then 2 s: long enough to ride out a spike, short enough
      // that the customer barely notices.
      const delayMs = 1000 * 2 ** attempt;
      if (!transient || attempt === MAX_ATTEMPTS - 1 || !budget.hasAtLeast(delayMs + MIN_MODEL_CALL_MS)) throw error;
      console.warn(`[engine] model busy (status ${status}), retrying in ${delayMs}ms`);
      recorder.addRetry();
      lastError = error;
      await sleep(delayMs);
    }
  }
  throw lastError ?? new Error("Model call failed after retries");
}

/**
 * A turn that failed (C4b): the customer is asked to try again, and anything
 * payable already created still reaches them. Only several failed turns in a
 * row hand the conversation to the team.
 */
async function failedTurn(args: {
  business: Business;
  sessionId: string;
  connector: BusinessConnector;
  error: unknown;
  consecutiveFailures: number;
  turnPayments: PaymentDetails[];
  say: (text: string) => Promise<void>;
  language: ChatLanguage;
}): Promise<TurnResult> {
  const { business, sessionId, connector, error, language } = args;
  const timedOut = error instanceof TurnTimeoutError || isBudgetError(error);
  const outcome: TurnOutcome = timedOut ? "timeout" : "model_error";
  if (!timedOut) console.error("[engine] model failed:", error);

  const decision = afterFailedTurn(args.consecutiveFailures);
  let text = timedOut ? texts(language).timeout : texts(language).retryLater;
  let escalated = false;
  try {
    await setConsecutiveFailures(sessionId, decision.failures);
    if (decision.handOff) {
      const reason = `Zaina failed ${decision.failures} turns in a row (${(error as Error)?.message ?? error}).`;
      alert(business, "system-error alert", {
        kind: "system-error",
        sessionId,
        summary: `Zaina system error: ${(error as Error)?.message ?? error}`,
        details: { "Failed turns in a row": decision.failures },
      });
      const handoff = await requestHandoff(business, sessionId, reason, new Date(), language);
      escalated = handoff.status !== "callback";
      text = handoff.status === "callback" ? handoff.tellCustomer : texts(language).handedOverAfterFailures;
    }
  } catch (handoffError) {
    console.error("[engine] handling a failed turn failed:", handoffError);
  }

  // A booking, request or verification created before the failure must still
  // reach the customer, or they never see its payment link.
  if (args.turnPayments.length > 0) {
    const recovery = paymentRecoveryMessage(args.turnPayments, language);
    text = decision.handOff ? `${recovery}\n\n${text}` : recovery;
  }
  try {
    await args.say(text);
  } catch (logError) {
    console.error("[engine] saving the failure reply failed:", logError);
  }
  return { reply: { status: "ok", reply: text, escalated: escalated || undefined }, outcome, error };
}

/**
 * C5: when the customer sends an M-Pesa code for this chat's booking, record
 * it and confirm. Returns the reply, or null to let Zaina answer as usual (no
 * code, no booking in this chat, or the booking is already paid).
 */
async function recordPaymentCode(
  business: Business,
  connector: BusinessConnector,
  sessionId: string,
  message: string,
  language: ChatLanguage,
): Promise<string | null> {
  if (!connector.recordChatPayment) return null;
  const say = texts(language);
  const codes = findMpesaCodes(message);
  if (codes.length !== 1) return null;
  const aboutPayment = mentionsPayment(message)
    || (await recentZainaReplies(sessionId, 3)).some((reply) => /m-?pesa/i.test(reply));
  if (!aboutPayment) return null;

  const code = codes[0];
  // A code already used for another conversation's booking isn't recorded
  // twice: the team checks it.
  const { rows: [claim] } = await inBusiness((_db, client) => client.query<{ session_id: string | null; booking_ref: string }>(
    "select session_id, booking_ref from payment_claims where business_id = $1 and code = $2",
    [business.id, code],
  ));
  if (claim && claim.session_id !== sessionId) {
    alert(business, "reused-code alert", {
      kind: "system-error",
      sessionId,
      summary: `M-Pesa code ${code} was sent again for a different booking`,
      details: { Code: code, "First used for booking": claim.booking_ref },
    });
    return say.mpesaUsedElsewhere;
  }

  const result = await connector.recordChatPayment(business, { sessionId, code });
  if (!result.ok) {
    if (result.reason !== "failed") return null;
    alert(business, "payment-code alert", {
      kind: "system-error",
      sessionId,
      summary: `Couldn't record M-Pesa code ${code} sent in the chat`,
      details: { Code: code, Error: result.detail ?? "" },
    });
    return say.mpesaUnmatched(code);
  }
  if (result.alreadyRecorded) {
    return say.mpesaAlreadyHave(code, result.bookingRef, result.confirmedIn);
  }
  await inBusiness((_db, client) => client.query(
    `insert into payment_claims (business_id, session_id, booking_ref, code, expected_amount, note)
     values ($1, $2, $3, $4, $5, $6) on conflict (business_id, code) do nothing`,
    [business.id, sessionId, result.bookingRef, code, result.expectedAmount, result.conflict],
  ));
  return say.mpesaRecorded(code, result.bookingRef, result.expectedAmount, result.conflict ? "conflict" : result.datesHeld ? "held" : "none", result.confirmedIn);
}
