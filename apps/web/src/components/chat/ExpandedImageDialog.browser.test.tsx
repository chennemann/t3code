import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../lib/attachImageAnnotation", () => ({ attachImageAnnotation: mocks.save }));

const mark = {
  id: "mark",
  x: 0.1,
  y: 0.1,
  width: 0.2,
  height: 0.2,
  comment: "First image comment",
};

// Real pixels so each image loads and reaches the annotation editor.
function imageSource(color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 8;
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 8, 8);
  return canvas.toDataURL("image/png");
}

function setup() {
  mocks.save.mockReset().mockResolvedValue("saved-attachment");
  const close = vi.fn();
  const dialog = (
    <ExpandedImageDialog
      preview={{
        images: [
          { src: imageSource("red"), name: "01.png", annotations: [mark] },
          { src: imageSource("green"), name: "02.png" },
          { src: imageSource("blue"), name: "03.png" },
        ],
        index: 0,
      }}
      composerTarget={{
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
      }}
      onClose={close}
    />
  );
  return { close, dialog };
}

const image = (name: string) => page.getByRole("img", { name, exact: true });

// Browser tests load no app CSS, so the dialog's fixed inert backdrop covers its
// unstyled popup and pointer clicks never reach it; click through the DOM instead.
async function click(name: string | RegExp) {
  const button = page.getByRole("button", { name, exact: typeof name === "string" });
  await expect.element(button).toBeInTheDocument();
  await act(() => (button.element() as HTMLButtonElement).click());
}

async function startEditing() {
  await click(/Edit annotations/);
  await expect.element(page.getByLabelText("Image annotation editor")).toBeInTheDocument();
}

it("saves edited annotations before moving and restores each image's draft on wraparound", async () => {
  const { close, dialog } = setup();
  await using _screen = await render(dialog);
  await startEditing();
  await click("Delete annotation 1");
  await click("Next media");
  await expect.element(image("02.png")).toBeInTheDocument();
  expect(mocks.save).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ name: "01.png" }),
    [],
    undefined,
  );
  await expect.element(page.getByLabelText("Image annotation editor")).toBeInTheDocument();
  await click("Next media");
  await expect.element(image("03.png")).toBeInTheDocument();
  await click("Next media");
  await expect.element(image("01.png")).toBeInTheDocument();
  await expect.element(page.getByLabelText("Comment 1")).not.toBeInTheDocument();
  await click("Previous media");
  await expect.element(image("03.png")).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledTimes(1);
});

it("keeps the current image and edits when saving fails, then allows retry", async () => {
  const { close, dialog } = setup();
  await using _screen = await render(dialog);
  await startEditing();
  await click("Delete annotation 1");
  mocks.save.mockRejectedValueOnce(new Error("No room for another attachment"));
  await click("Next media");
  await expect.element(page.getByRole("alert")).toHaveTextContent("No room for another attachment");
  await expect.element(image("01.png")).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  await click("Next media");
  await expect.element(image("02.png")).toBeInTheDocument();
});

it("lets the reader discard unsaved edits after a fetch error and continue without reloading", async () => {
  const { close, dialog } = setup();
  await using _screen = await render(dialog);
  await startEditing();
  await click("Delete annotation 1");
  mocks.save.mockRejectedValue(new TypeError("Failed to fetch"));
  await click("Next media");
  await expect.element(page.getByRole("alert")).toHaveTextContent("Failed to fetch");
  await click(/Discard unsaved changes/);
  await expect.element(page.getByLabelText("Image annotation editor")).not.toBeInTheDocument();
  await expect
    .poll(
      () => document.querySelector('[aria-label="Saved annotation comments"]')?.textContent ?? "",
    )
    .toContain(mark.comment);
  await click("Next media");
  await expect.element(image("02.png")).toBeInTheDocument();
  await click("Close image preview");
  expect(close).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledOnce();
});

it("Escape saves edited annotation comments before closing the preview", async () => {
  const { close, dialog } = setup();
  await using _screen = await render(dialog);
  await startEditing();
  const comment = page.getByRole("textbox", { name: "Comment 1" });
  await userEvent.fill(comment, "Updated comment");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(mocks.save).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    [expect.objectContaining({ comment: "Updated comment" })],
    undefined,
  );
});

describe("ExpandedImageDialog", () => {
  it("Enter saves after using the canvas following a toolbar click", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async (yOffset: number) => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + yOffset);
      await mouse("mouseMoved", box.left + 40, box.top + yOffset);
      await mouse("mouseReleased", box.left + 40, box.top + yOffset);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    const done = screen.getByRole("button", { name: "Done" });

    for (const yOffset of [12, 36]) await drawStroke(yOffset);

    await userEvent.click(erase);
    await expect.element(erase).toHaveFocus();
    const box = overlay.element().getBoundingClientRect();
    await mouse("mousePressed", box.left + 25, box.top + 36);
    await mouse("mouseReleased", box.left + 25, box.top + 36);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(done).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(done).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toHaveFocus();
  });

  it("picking a color swatch while typing a text label recolors the preview and saved image", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a 2d canvas context");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    let savedFile: File | null = null;
    const save = vi.fn(async (saved: File) => {
      savedFile = saved;
      return { src, file: saved };
    });
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src,
              name: "shot.png",
              mimeType: "image/png",
              edit: { file, name: "shot.png", mimeType: "image/png", save },
            },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a text label (T)" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const box = overlay.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });

    const input = screen.getByRole("textbox", { name: "Text label" });
    await userEvent.type(input, "Bug");
    await userEvent.click(screen.getByRole("radio", { name: "Red" }));
    await userEvent.type(input, " here");
    await vi.waitFor(() => {
      const label = overlay.element().querySelector("text");
      expect(label?.textContent).toBe("Bug here");
      expect(label?.getAttribute("fill")).toBe("#ef4444");
      expect(label?.getAttribute("stroke")).toBe("rgba(0,0,0,0.6)");
    });

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    if (!savedFile) throw new Error("Expected flattened image file");

    const bitmap = await createImageBitmap(savedFile);
    using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
    const decoded = document.createElement("canvas");
    decoded.width = bitmap.width;
    decoded.height = bitmap.height;
    const decodedContext = decoded.getContext("2d");
    if (!decodedContext) throw new Error("Expected a 2d canvas context");
    decodedContext.drawImage(bitmap, 0, 0);
    const { data } = decodedContext.getImageData(0, 0, decoded.width, decoded.height);
    let redPixels = 0;
    let bluePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]!;
      const g = data[index + 1]!;
      const b = data[index + 2]!;
      if (r > 180 && g < 120 && b < 120) redPixels += 1;
      else if (b > 150 && r < 120) bluePixels += 1;
    }
    expect(redPixels).toBeGreaterThan(0);
    expect(bluePixels).toBe(0);
  });
});
