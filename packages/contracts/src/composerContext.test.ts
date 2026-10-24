import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  COMPOSER_CONTEXT_KINDS,
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "./composerContext.ts";

const decodeRecord = Schema.decodeUnknownOption(ComposerContextRecord);
const decodeRecordSync = Schema.decodeUnknownSync(ComposerContextRecord);
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const base = { version: 1, contextId: "ctx_1" } as const;

describe("image annotation bounds", () => {
  const mark = { id: "circle-1", x: 0.1, y: 0.2, width: 0.4, height: 0.3, comment: "Change this." };
  const record = {
    ...base,
    kind: "image",
    label: "screenshot.png",
    name: "screenshot.png",
    attachmentId: "att_1",
    mimeType: "image/png",
    sizeBytes: 10,
  };
  it("round-trips editable rectangles, including marks whose comments are still empty", () => {
    expect(
      decodeRecordSync({
        ...record,
        annotations: [mark, { ...mark, id: "circle-2", comment: "" }],
      }),
    ).toMatchObject({ annotations: [mark, { ...mark, id: "circle-2", comment: "" }] });
  });
  it("preserves source dimensions for pixel coordinates and rejects invalid sizes", () => {
    const sized = { ...mark, imageSize: { width: 3840, height: 2160 } };
    expect(decodeRecordSync({ ...record, annotations: [sized] })).toMatchObject({
      annotations: [sized],
    });
    for (const imageSize of [
      { width: 0, height: 2160 },
      { width: 3840, height: -1 },
      { width: 1.5, height: 2160 },
    ]) {
      expect(
        Option.isNone(decodeRecord({ ...record, annotations: [{ ...mark, imageSize }] })),
      ).toBe(true);
    }
  });
  it("rejects regions outside the image and bounds annotation payloads", () => {
    for (const invalid of [
      { ...mark, x: -0.1 },
      { ...mark, x: 0.9 },
      { ...mark, width: 0 },
      { ...mark, y: Infinity },
      { ...mark, comment: "x".repeat(8_001) },
    ]) {
      expect(Option.isNone(decodeRecord({ ...record, annotations: [invalid] }))).toBe(true);
    }
    expect(
      Option.isNone(
        decodeRecord({
          ...record,
          annotations: Array.from({ length: 101 }, (_, i) => ({ ...mark, id: String(i) })),
        }),
      ),
    ).toBe(true);
  });
  it("preserves which annotations are already part of a flattened snapshot", () => {
    expect(
      decodeRecordSync({ ...record, annotations: [mark], burnedAnnotationCount: 1 }),
    ).toMatchObject({ burnedAnnotationCount: 1, annotations: [mark] });
    expect(
      Option.isNone(decodeRecord({ ...record, annotations: [mark], burnedAnnotationCount: 2 })),
    ).toBe(true);
  });
});

const knownRecords: Record<(typeof COMPOSER_CONTEXT_KINDS)[number], Record<string, unknown>> = {
  image: {
    ...base,
    kind: "image",
    label: "checkout-error.png",
    attachmentId: "att_1",
    name: "checkout-error.png",
    mimeType: "image/png",
    sizeBytes: 1234,
  },
  file: {
    ...base,
    kind: "file",
    label: "notes.txt",
    attachmentId: "att_2",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  },
  terminal: {
    ...base,
    kind: "terminal",
    label: "Terminal 1 lines 509-514",
    terminalId: "term-1",
    terminalLabel: "Terminal 1",
    lineStart: 509,
    lineEnd: 514,
    text: "error: boom\n  at main.ts:1",
  },
  element: {
    ...base,
    kind: "element",
    label: "<Button>",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    tagName: "button",
    selector: "#pay",
    htmlPreview: '<button id="pay">Pay</button>',
    componentName: "Button",
    source: { functionName: "Button", fileName: "Button.tsx", lineNumber: 12, columnNumber: 3 },
    styles: "color: red;",
  },
  "preview-annotation": {
    ...base,
    kind: "preview-annotation",
    label: "Checkout",
    annotationId: "ann_1",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Make this bigger",
    targetSummary: "1 selected element",
    styleChanges: ["font-size: 20px"],
    elements: [
      {
        pageUrl: "http://localhost:3000/checkout",
        pageTitle: "Checkout",
        tagName: "button",
        selector: "#pay",
        htmlPreview: "<button>Pay</button>",
        componentName: "Button",
        source: null,
        styles: "",
      },
    ],
    screenshotContextId: "ctx_2",
  },
  "review-comment": {
    ...base,
    kind: "review-comment",
    label: "ChatComposer.tsx L4118",
    sectionId: "diff-1",
    sectionTitle: "Changes",
    filePath: "apps/web/src/ChatComposer.tsx",
    startIndex: 4118,
    endIndex: 4118,
    rangeLabel: "L4118",
    text: "Why is this here?",
    diff: "+ const x = 1;",
    fenceLanguage: "diff",
    pullRequest: {
      number: 42,
      title: "Improve context chips",
      url: "https://github.com/pingdotgg/t3code/pull/42",
      headBranch: "feat/context-chips",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
  },
  mention: { ...base, kind: "mention", label: "@src/index.ts", path: "src/index.ts" },
  skill: { ...base, kind: "skill", label: "$pinchtab", name: "pinchtab" },
  thread: {
    ...base,
    kind: "thread",
    label: "Fix login flow",
    environmentId: "environment-1",
    threadId: "thread-1",
    title: "Fix login flow",
  },
  environment: {
    ...base,
    kind: "environment",
    label: "vps",
    environmentId: "environment-vps",
  },
  response: {
    ...base,
    kind: "response",
    label: "Reviewer (search) finished",
    citation: {
      version: 1,
      environmentId: "environment-1",
      threadId: "thread-1",
      messageId: "message-1",
      text: "Reviewer (search) finished and returned blocked on one finding.",
      start: 0,
      end: 63,
      prefix: "",
      suffix: " I read its report",
    },
    itemId: "turn-item-1",
    subagents: [
      { threadId: "thread-2", title: "review pr 412 (search)" },
      { threadId: "thread-3", title: "review pr 413", environmentId: "environment-2" },
    ],
  },
};

describe("ComposerContextRecord", () => {
  it("keeps unknown kinds with their payload", () => {
    const decoded = decodeRecord({
      ...base,
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
    expect(Option.getOrThrow(decoded)).toEqual({
      version: 1,
      contextId: "ctx_1",
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
  });
});

describe("OrchestrationMessageContext", () => {
  it("drops undecodable records and keeps valid siblings", () => {
    const context = decodeContext({
      version: 1,
      records: [
        knownRecords.skill,
        { version: 1, kind: "image" },
        { ...knownRecords.terminal, contextId: "ctx_2" },
      ],
    });
    expect(context.records.map((record) => record.kind)).toEqual(["skill", "terminal"]);
  });
});

describe("ReviewCommentContextRecord", () => {
  it("accepts a section id derived from a maximum-length file path", () => {
    const filePath = `src/${"a".repeat(2_044)}`;
    const decoded = decodeRecord({
      ...knownRecords["review-comment"],
      sectionId: `pull-request-guide:${filePath}`,
      filePath,
    });
    expect(Option.getOrThrow(decoded)).toMatchObject({ kind: "review-comment", filePath });
  });
});
