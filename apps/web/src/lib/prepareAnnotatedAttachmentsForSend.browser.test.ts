import { describe, expect, it } from "vite-plus/test";
import type { ComposerImageAttachment, ComposerFileAttachment } from "../composerDraftStore";
import { prepareAnnotatedAttachmentsForSend } from "./prepareAnnotatedAttachmentsForSend";
import { attachmentContextRecord } from "./composerContextRecords";
import { dataUrlToFile } from "./imageCompression";

const mark = {
  id: "circle-1",
  x: 0.1,
  y: 0.2,
  width: 0.3,
  height: 0.4,
  comment: "Make this larger.",
};

function original(): ComposerImageAttachment {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 200;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, 200, 200);
  const previewUrl = canvas.toDataURL("image/png");
  const file = dataUrlToFile(previewUrl, "original.png", "image/png");
  return {
    type: "image",
    id: "original",
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl,
    file,
    annotations: [mark],
  };
}

async function pixel(file: File, x: number, y: number) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(x, y, 1, 1).data];
  } finally {
    bitmap.close();
  }
}

describe("prepare annotated attachments for sending", () => {
  it("renders a fresh upload while preserving the editable draft, context identity and unrelated attachments", async () => {
    const source = Object.freeze(original());
    const plain = { ...original(), id: "plain", annotations: [] };
    const file: ComposerFileAttachment = {
      type: "file",
      id: "file",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      file: new File(["a"], "notes.txt"),
    };
    const result = await prepareAnnotatedAttachmentsForSend([plain, source, file]);
    expect(result[0]).toBe(plain);
    expect(result[2]).toBe(file);
    const sent = result[1]!;
    expect(sent.id).not.toBe(source.id);
    expect(sent.file).not.toBe(source.file);
    expect(sent).toMatchObject({
      name: "original-annotated.png",
      mimeType: "image/png",
      annotations: [mark],
      burnedAnnotationCount: 1,
    });
    expect(await pixel(source.file, 20, 80)).toEqual([255, 255, 255, 255]);
    expect(await pixel(sent.file!, 20, 80)).not.toEqual([255, 255, 255, 255]);
    expect(source.burnedAnnotationCount).toBeUndefined();
    expect(
      attachmentContextRecord({
        attachment: { ...sent, id: source.id },
        attachmentId: "rendered-upload",
      }),
    ).toMatchObject({
      contextId: "image_original",
      attachmentId: "rendered-upload",
      burnedAnnotationCount: 1,
      annotations: [mark],
    });
  });

  it("only burns new circles onto a flattened snapshot and preserves the completed copy on resending", async () => {
    const source = {
      ...original(),
      burnedAnnotationCount: 1,
      annotations: [
        mark,
        {
          ...mark,
          id: "circle-2",
          x: 0.7,
          y: 0.7,
          width: 0.2,
          height: 0.2,
          comment: "New request.",
        },
      ],
    };
    const [sent] = await prepareAnnotatedAttachmentsForSend([source]);
    expect(sent).toMatchObject({ burnedAnnotationCount: 2, annotations: source.annotations });
    expect(await pixel(sent!.file!, 20, 80)).toEqual([255, 255, 255, 255]);
    expect(await pixel(sent!.file!, 140, 160)).not.toEqual([255, 255, 255, 255]);
    expect((await prepareAnnotatedAttachmentsForSend([sent!]))[0]).toBe(sent);
  });

  it("leaves draft pixels and marks available after a decode failure so a repaired image can be retried", async () => {
    const source = {
      ...original(),
      file: new File(["invalid"], "original.png", { type: "image/png" }),
    };
    await expect(prepareAnnotatedAttachmentsForSend([source])).rejects.toThrow();
    expect(source.annotations).toEqual([mark]);
    expect(await source.file.text()).toBe("invalid");
    source.file = original().file;
    const [retried] = await prepareAnnotatedAttachmentsForSend([source]);
    expect(retried?.id).not.toBe(source.id);
    expect(await pixel(retried!.file!, 20, 80)).not.toEqual([255, 255, 255, 255]);
  });
});
