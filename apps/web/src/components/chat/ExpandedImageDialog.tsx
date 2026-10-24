import { memo, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useGT } from "gt-react";
import {
  CircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  TextIcon,
  XIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { MediaActions, type MediaActionSource, useMediaActions } from "../media/MediaActions";
import type { AttachPreviewFile } from "../media/mediaContent";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { isContextMenuOpen } from "../../contextMenuFallback";
import {
  SnapShotAccessibilityData,
  SnapShotCopyButton,
  SnapShotContentsButton,
  snapShotAccessibilityDetails,
} from "./SnapShotAttachmentDetails";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";
import {
  type EditedImage,
  ImageAnnotationOverlay,
  type ImageAnnotationStatus,
} from "./ImageAnnotationOverlay";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { expandedImageKey } from "./ExpandedImagePreview";
import { registerChatOverlay } from "./threadOverlayRetention";
import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOwnerWindow } from "../../lib/ownerWindow";

import { ImageAnnotationEditor, type ImageAnnotationEditorHandle } from "./ImageAnnotationEditor";
import { attachImageAnnotation } from "../../lib/attachImageAnnotation";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ImageAnnotation } from "../../lib/imageAnnotations";
import { useClientSettings } from "../../hooks/useSettings";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
  composerTarget?: ComposerThreadTarget | undefined;
  onAttachFile?: AttachPreviewFile | undefined;
}

function AttachPreviewFileButton(props: {
  readonly source: MediaActionSource;
  readonly disabled: boolean;
  readonly onAttach: AttachPreviewFile;
}) {
  const gt = useGT();
  const { readAttachmentFile, canReadMedia } = useMediaActions(props.source);
  const [attaching, setAttaching] = useState(false);
  const disabled = props.disabled || !canReadMedia || attaching;
  const label = gt`Add to chat`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          aria-label={label}
          aria-disabled={disabled}
          onClick={() => {
            if (disabled) return;
            setAttaching(true);
            void props.onAttach(readAttachmentFile).finally(() => setAttaching(false));
          }}
          size="icon"
          variant="media-action"
        />
      }
      label={label}
    >
      <MessageSquarePlusIcon aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}

const EXPANDED_MEDIA_STATE_CLASS_NAME =
  "flex aspect-auto h-48 min-h-0 w-[min(var(--media-width),32rem)] flex-col items-center justify-center gap-3 rounded-lg border border-border/70 bg-black p-6 text-center text-sm text-white shadow-2xl";

function ExpandedMediaFailure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={EXPANDED_MEDIA_STATE_CLASS_NAME}>
      {children}
    </div>
  );
}

function itemMimeType(item: ExpandedImageItem): string | undefined {
  if (item.mimeType) return item.mimeType;
  const reference = item.actionsSource?.reference;
  const fileName = reference && mediaReferenceFileName(reference);
  if (fileName) {
    return mediaMimeTypeFromExtension(fileName.slice(fileName.lastIndexOf("."))) ?? undefined;
  }
  return mediaMimeType(item.src ?? "") ?? undefined;
}

function ExpandedVideo({ item }: { readonly item: ExpandedImageItem }) {
  const asset = item.actionsSource?.asset;
  const assetUrl = useAssetUrlState(asset?.environmentId ?? null, asset?.resource ?? null);
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const src = asset
    ? assetUrl._tag === "Success"
      ? assetUrl.url + (item.srcFragment ?? "")
      : null
    : item.src;
  return (
    <MediaVideoPlayer
      src={src}
      label={item.name}
      sourceFailed={assetUrl._tag === "Failure"}
      originalUrl={item.originalUrl}
      preload="metadata"
      autoPlay={item.autoPlay ?? true}
      className="block max-h-[var(--media-height)] max-w-[var(--media-width)] text-center"
      videoClassName="aspect-auto max-h-[var(--media-height)] w-auto max-w-[var(--media-width)] rounded-lg border border-border/70 shadow-2xl"
      stateClassName={EXPANDED_MEDIA_STATE_CLASS_NAME}
      onRetry={asset ? refreshAssetUrl : undefined}
    />
  );
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
  onAttachFile,
  composerTarget,
}: ExpandedImageDialogProps) {
  const gt = useGT();
  const imageOpenAction = useClientSettings((settings) => settings.imageOpenAction);
  const [annotating, setAnnotating] = useState(() =>
    Boolean(
      composerTarget &&
      !preview.annotationDisabled &&
      preview.images[preview.index]?.type !== "video" &&
      imageOpenAction === "annotate",
    ),
  );
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationInitialMarks, setAnnotationInitialMarks] = useState<
    ReadonlyArray<ImageAnnotation>
  >(
    () =>
      preview.images[preview.index]?.annotations?.slice(
        preview.images[preview.index]?.burnedAnnotationCount ?? 0,
      ) ?? [],
  );
  const annotationDrafts = useRef(new Map<string, ImageAnnotation[]>());
  const [savedAnnotations, setSavedAnnotations] = useState<
    Record<string, ReadonlyArray<ImageAnnotation>>
  >({});
  const savedComposerIds = useRef(new Map<string, string>());
  const closeDestination = useRef<"close" | -1 | 1>("close");
  const annotationEditorRef = useRef<ImageAnnotationEditorHandle>(null);
  const [imageOffset, setImageOffset] = useState(0);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const [accessibilityDetailsSrc, setAccessibilityDetailsSrc] = useState<string | null>(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  // Drawing happens in place over the current image, so the preview around it never moves.
  const [editing, setEditing] = useState(false);
  const [editStatus, setEditStatus] = useState<ImageAnnotationStatus>({
    dirty: false,
    saving: false,
  });
  // A saved edit replaces the draft's bytes; show them here without reopening the preview.
  const [editedImages, setEditedImages] = useState<Readonly<Record<number, EditedImage>>>({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const ownerWindow = useOwnerWindow();
  const [returnFocus] = useState(() => {
    const target = ownerWindow.document.activeElement as HTMLElement | null;
    return { target, focusVisible: target?.matches(":focus-visible") ?? false };
  });
  // The host unmounts the dialog outright, so Base UI never runs finalFocus. Without
  // this, focus stays on the removed dialog, and the composer that owned the opener
  // reads that as a blur and rests. Preserve mouse focus when Escape closes it.
  const close = () => {
    flushSync(onClose);
    const { target, focusVisible } = returnFocus;
    if (target?.isConnected) target.focus({ preventScroll: true, focusVisible });
  };
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Only a press that starts and ends on the empty area closes; a drag across it does not.
  const emptyAreaPressRef = useRef(false);
  const imageCount = preview.images.length;
  const index =
    imageCount > 0 ? (((preview.index + imageOffset) % imageCount) + imageCount) % imageCount : 0;
  const previewItem = preview.images[index];
  const editedImage = editedImages[index];
  const item =
    previewItem && editedImage
      ? {
          ...previewItem,
          src: editedImage.src,
          name: editedImage.file.name,
          mimeType: editedImage.file.type,
          ...(previewItem.edit
            ? {
                edit: {
                  ...previewItem.edit,
                  file: editedImage.file,
                  name: editedImage.file.name,
                  mimeType: editedImage.file.type,
                },
              }
            : {}),
        }
      : previewItem;
  const visibleAnnotations = item?.src
    ? (savedAnnotations[item.src] ?? item.annotations)
    : undefined;
  const priorAnnotations = item?.annotations?.slice(0, item.burnedAnnotationCount ?? 0) ?? [];
  const source: MediaActionSource = item?.actionsSource ?? {
    kind: item?.type === "video" ? "video" : "image",
    name: item?.name ?? gt`Media`,
    src: item?.src ?? null,
  };
  const openFile = source.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...source,
        onOpenFile: () => {
          openFile();
          close();
        },
      }
    : source;

  const exitEdit = () => {
    // Commit the exit before focusing so the hidden header and its draw button show again.
    flushSync(() => {
      setEditing(false);
      setEditStatus({ dirty: false, saving: false });
    });
    editButtonRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = () => {
    if (!editStatus.saving) exitEdit();
  };

  const navigateImage = (direction: -1 | 1) => {
    if (editing) {
      if (editStatus.dirty) return;
      exitEdit();
    }
    setImageOffset((current) => current + direction);
  };

  const requestClose = () => {
    if (annotationBusy) return;
    if (annotating) {
      void annotationEditorRef.current?.close();
    } else {
      close();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (annotating) return;
    if (event.defaultPrevented || isContextMenuOpen() || event.target instanceof HTMLVideoElement)
      return;
    if (!editing && zoomableImageRef.current?.pan(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (imageCount <= 1) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      navigateImage(-1);
      return;
    }
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(1);
  };

  if (!item) return null;
  const isVideo = item.type === "video";
  const imageUnavailable = item.src === null || failedImageSrc === item.src;
  const editTarget = editing && !isVideo ? item.edit : undefined;
  const openOriginalLink =
    item.originalUrl && resolveExternalWebLinkHost(item.originalUrl) !== null ? (
      <OpenMediaLink originalUrl={item.originalUrl} />
    ) : null;
  const accessibilityDetails = item.source ? snapShotAccessibilityDetails(item.source) : undefined;
  const showingAccessibilityDetails =
    Boolean(accessibilityDetails) && accessibilityDetailsSrc === item.src;
  const contentsLabel = showingAccessibilityDetails
    ? gt`Show screenshot`
    : accessibilityDetails?.format === "json"
      ? gt`Show accessibility JSON`
      : gt`Show extracted text`;

  return (
    <Dialog
      open
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Escape belongs to an open context menu first.
        if (eventDetails.reason === "escape-key" && isContextMenuOpen()) {
          eventDetails.cancel();
          return;
        }
        // While drawing, Escape cancels the drawing and nothing else closes the preview.
        if (editing) {
          eventDetails.cancel();
          if (eventDetails.reason === "escape-key") cancelEdit();
          return;
        }
        if (annotating || annotationBusy) eventDetails.cancel();
        requestClose();
      }}
    >
      <DialogPopup
        {...composerFloatingLayerProps}
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1 h-full max-h-[92vh] w-[92vw] max-w-[92vw] items-center justify-center overflow-visible [--media-width:92vw] [--media-height:min(calc((100vh-var(--native-titlebar-height,0px))*0.86),calc(100vh-var(--native-titlebar-height,0px)-160px))] sm:[--media-width:calc(92vw-96px)]"
        onKeyDown={onKeyDown}
        initialFocus={closeButtonRef}
        finalFocus={() => returnFocus.target}
        onPointerDown={(event) => {
          emptyAreaPressRef.current = event.target === event.currentTarget;
        }}
        // A press released on the image still clicks the popup, their common ancestor.
        onPointerUp={(event) => {
          if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
        }}
        onClick={(event) => {
          if (emptyAreaPressRef.current && event.target === event.currentTarget && !editing)
            requestClose();
          emptyAreaPressRef.current = false;
        }}
      >
        <DialogTitle className="sr-only">
          {isVideo ? gt`Expanded video preview` : gt`Expanded image preview`}
        </DialogTitle>
        {annotating && item.src && composerTarget ? (
          <MediaActions source={actionsSource}>
            <div className="contents">
              <ImageAnnotationEditor
                ref={annotationEditorRef}
                key={item.src}
                src={item.src}
                name={item.name}
                initialAction={imageOpenAction}
                details={
                  item.source ? (
                    <SnapShotContentsButton source={item.source} side="top" />
                  ) : undefined
                }
                onNavigate={
                  imageCount > 1
                    ? (direction) => {
                        closeDestination.current = direction;
                        void annotationEditorRef.current?.close();
                      }
                    : undefined
                }
                initialMarks={annotationInitialMarks}
                priorMarks={priorAnnotations}
                onDraftChange={(marks) => {
                  if (item.src) annotationDrafts.current.set(item.src, marks);
                }}
                onBusyChange={setAnnotationBusy}
                onDiscard={() => {
                  if (item.src) {
                    const saved = savedAnnotations[item.src] ?? item.annotations ?? [];
                    annotationDrafts.current.set(
                      item.src,
                      saved.slice(item.burnedAnnotationCount ?? 0),
                    );
                  }
                  setAnnotating(false);
                }}
                navigation={
                  imageCount > 1 ? (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="overlay"
                        size="icon-sm"
                        aria-label={gt`Previous media`}
                        disabled={annotationBusy}
                        onClick={() => {
                          closeDestination.current = -1;
                          void annotationEditorRef.current?.close();
                        }}
                      >
                        <ChevronLeftIcon />
                      </Button>
                      <span className="text-xs" aria-live="polite">
                        {index + 1}/{imageCount}
                      </span>
                      <Button
                        variant="overlay"
                        size="icon-sm"
                        aria-label={gt`Next media`}
                        disabled={annotationBusy}
                        onClick={() => {
                          closeDestination.current = 1;
                          void annotationEditorRef.current?.close();
                        }}
                      >
                        <ChevronRightIcon />
                      </Button>
                    </div>
                  ) : undefined
                }
                onApply={async ({ annotations, changed }) => {
                  const savedMarks = [...priorAnnotations, ...annotations];
                  const destination = closeDestination.current;
                  closeDestination.current = "close";
                  const id = changed
                    ? await attachImageAnnotation(
                        composerTarget,
                        {
                          src: item.src!,
                          name: item.name,
                          burnedAnnotationCount: item.burnedAnnotationCount,
                        },
                        savedMarks,
                        item.composerImageId ?? savedComposerIds.current.get(item.src!),
                      )
                    : undefined;
                  if (id) savedComposerIds.current.set(item.src!, id);
                  setSavedAnnotations((saved) => ({ ...saved, [item.src!]: savedMarks }));
                  if (typeof destination === "number") {
                    const next =
                      preview.images[
                        (((index + destination) % imageCount) + imageCount) % imageCount
                      ]!;
                    if (next.type === "video" || next.src === null) setAnnotating(false);
                    setAnnotationInitialMarks(
                      annotationDrafts.current.get(next.src!) ??
                        next.annotations?.slice(next.burnedAnnotationCount ?? 0) ??
                        [],
                    );
                    navigateImage(destination);
                  } else close();
                }}
              />
            </div>
          </MediaActions>
        ) : (
          <>
            {editing && (
              <div className="absolute end-0 top-0 z-20">
                <Button
                  type="button"
                  size="icon"
                  variant="media-action"
                  onClick={cancelEdit}
                  aria-label={gt`Cancel drawing`}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </div>
            )}
            {imageCount > 1 && (
              <Button
                type="button"
                size="icon"
                variant="media-navigation"
                className="left-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
                aria-label={gt`Previous media`}
                disabled={editing && editStatus.dirty}
                onClick={() => navigateImage(-1)}
              >
                <ChevronLeftIcon className="size-5" />
              </Button>
            )}
            <MediaActions source={actionsSource} showTooltip={false}>
              <div className="relative isolate z-10 flex max-h-full max-w-[var(--media-width)] flex-col items-center">
                <div
                  className={cn(
                    "mb-2 flex w-full min-w-[min(14rem,var(--media-width))] items-center gap-2 contain-inline-size",
                    editing && "invisible",
                  )}
                >
                  <span
                    dir="auto"
                    className="mr-auto truncate text-sm font-medium text-white/90"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    {item.name}
                    {imageCount > 1 ? ` (${index + 1}/${imageCount})` : ""}
                  </span>
                  {accessibilityDetails && item.source ? (
                    <SharedTooltipTrigger
                      render={
                        <Button
                          aria-label={contentsLabel}
                          aria-pressed={showingAccessibilityDetails}
                          onClick={() =>
                            setAccessibilityDetailsSrc(
                              showingAccessibilityDetails ? null : item.src,
                            )
                          }
                          size="icon"
                          variant="media-action"
                        />
                      }
                      label={contentsLabel}
                    >
                      {showingAccessibilityDetails ? (
                        <ImageIcon aria-hidden="true" />
                      ) : (
                        <TextIcon aria-hidden="true" />
                      )}
                    </SharedTooltipTrigger>
                  ) : item.source ? (
                    <SnapShotContentsButton source={item.source} expanded />
                  ) : null}
                  {item.onCopySnapshot && (
                    <SnapShotCopyButton onCopy={item.onCopySnapshot} expanded />
                  )}
                  {onAttachFile ? (
                    <AttachPreviewFileButton
                      source={actionsSource}
                      disabled={
                        (item.src === null && actionsSource.asset === undefined) ||
                        (!isVideo && failedImageSrc === item.src)
                      }
                      onAttach={onAttachFile}
                    />
                  ) : null}
                  {item.edit && !isVideo ? (
                    <SharedTooltipTrigger
                      render={
                        <Button
                          ref={editButtonRef}
                          aria-label={gt`Draw on image`}
                          disabled={showingAccessibilityDetails || imageUnavailable}
                          onClick={() => setEditing(true)}
                          size="icon"
                          variant="media-action"
                        />
                      }
                      label={gt`Draw on image`}
                    >
                      <PencilIcon aria-hidden="true" />
                    </SharedTooltipTrigger>
                  ) : null}
                  <Button
                    type="button"
                    ref={closeButtonRef}
                    size="icon"
                    variant="media-action"
                    onClick={close}
                    aria-label={isVideo ? gt`Close video preview` : gt`Close image preview`}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </div>
                {item.type === "video" ? (
                  <ExpandedVideo key={index} item={item} />
                ) : showingAccessibilityDetails ? (
                  accessibilityDetails ? (
                    <SnapShotAccessibilityData
                      details={accessibilityDetails}
                      className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] transition-opacity duration-140 ease-out starting:opacity-0 rounded-lg border border-border/70 bg-background p-4 text-xs leading-5 shadow-2xl motion-reduce:transition-none"
                    />
                  ) : null
                ) : item.src === null || failedImageSrc === item.src ? (
                  <ExpandedMediaFailure>
                    <p>
                      {openOriginalLink
                        ? gt`This image could not be loaded.`
                        : gt`Image unavailable. The file may have been moved or deleted.`}
                    </p>
                    {openOriginalLink}
                  </ExpandedMediaFailure>
                ) : (
                  <ZoomableImage
                    ref={zoomableImageRef}
                    key={`${index}:${item.src}`}
                    src={item.src}
                    name={item.name}
                    mimeType={itemMimeType(item)}
                    annotations={visibleAnnotations}
                    burnedAnnotationCount={item.burnedAnnotationCount}
                    onError={() => {
                      setFailedImageSrc(item.src);
                      setEditing(false);
                      setEditStatus({ dirty: false, saving: false });
                    }}
                    overlay={
                      editTarget ? (
                        <ImageAnnotationOverlay
                          target={editTarget}
                          onStatusChange={setEditStatus}
                          onSaved={(edited) => {
                            setEditedImages((current) => ({ ...current, [index]: edited }));
                            exitEdit();
                          }}
                          onExit={exitEdit}
                        />
                      ) : undefined
                    }
                  />
                )}
                {composerTarget &&
                  !preview.annotationDisabled &&
                  item.type !== "video" &&
                  item.src &&
                  failedImageSrc !== item.src &&
                  !showingAccessibilityDetails &&
                  !editing && (
                    <div className="mt-3 flex justify-center">
                      <Button
                        variant="overlay"
                        size="sm"
                        onClick={() => {
                          setAnnotationInitialMarks(
                            annotationDrafts.current.get(item.src!) ??
                              item.annotations?.slice(item.burnedAnnotationCount ?? 0) ??
                              [],
                          );
                          setAnnotating(true);
                        }}
                      >
                        <CircleIcon />
                        {(visibleAnnotations?.length ?? 0) > priorAnnotations.length
                          ? gt`Edit annotations`
                          : gt`Annotate image`}
                      </Button>
                    </div>
                  )}
                {visibleAnnotations?.length && item.type !== "video" ? (
                  <aside
                    aria-label={gt`Saved annotation comments`}
                    className="absolute right-0 bottom-16 z-20 max-h-48 w-72 max-w-[85vw] space-y-2 overflow-auto rounded-lg border border-border bg-background p-3 text-sm text-foreground shadow-lg"
                  >
                    {visibleAnnotations.map((mark, index) => (
                      <p key={mark.id} className="whitespace-pre-wrap break-words">
                        <span className="font-semibold text-image-annotation">{index + 1}.</span>{" "}
                        {mark.comment || gt`No comment`}
                      </p>
                    ))}
                  </aside>
                ) : null}
              </div>
            </MediaActions>
            {imageCount > 1 && (
              <Button
                type="button"
                size="icon"
                variant="media-navigation"
                className="right-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
                aria-label={gt`Next media`}
                disabled={editing && editStatus.dirty}
                onClick={() => navigateImage(1)}
              >
                <ChevronRightIcon className="size-5" />
              </Button>
            )}
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
});

// Keep preview state outside ChatView to isolate dialog renders.
type ExpandedImagePreviewState = {
  readonly threadKey: string;
  readonly composerTarget?: ComposerThreadTarget | undefined;
  readonly preview: ExpandedImagePreview;
  readonly fromTimeline: boolean;
} | null;

const expandedImagePreviewAtom = Atom.make<ExpandedImagePreviewState>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat:expanded-image-preview"),
);

function ownedSrc(state: ExpandedImagePreviewState): string | null {
  const item = state?.preview.images[state.preview.index];
  return item?.ownsSrc === true ? item.src : null;
}

// The preview owns a blob URL made for it, so whatever replaces it releases that URL.
function setExpandedImagePreview(next: ExpandedImagePreviewState): void {
  const previous = ownedSrc(appAtomRegistry.get(expandedImagePreviewAtom));
  appAtomRegistry.set(expandedImagePreviewAtom, next);
  if (previous !== null && previous !== ownedSrc(next)) URL.revokeObjectURL(previous);
}

export function openExpandedImagePreview(
  threadKey: string,
  preview: ExpandedImagePreview,
  fromTimeline = false,
): void {
  setExpandedImagePreview({ threadKey, preview, fromTimeline });
}

function closeExpandedImagePreview(): void {
  setExpandedImagePreview(null);
}

// Leaving the thread's route (or the chat view) drops its preview.
registerChatOverlay((shown) => {
  const current = appAtomRegistry.get(expandedImagePreviewAtom);
  if (current !== null && !shown(current.threadKey)) closeExpandedImagePreview();
});

export function ExpandedImageDialogHost({
  threadKey,
  onAttachFile,
  composerTarget,
}: {
  readonly threadKey: string;
  readonly composerTarget?: ComposerThreadTarget | undefined;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const state = useAtomValue(expandedImagePreviewAtom);
  if (state?.threadKey !== threadKey) return null;
  const { preview, fromTimeline } = state;
  return (
    <ExpandedImageDialog
      key={expandedImageKey(preview)}
      preview={preview}
      composerTarget={composerTarget}
      onClose={closeExpandedImagePreview}
      onAttachFile={fromTimeline ? onAttachFile : undefined}
    />
  );
}
