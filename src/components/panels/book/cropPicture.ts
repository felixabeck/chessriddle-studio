import { BOOK_PAGE_UNITS, type PageArea } from "@/utils/book";

/** Long edge of a diagram picture sent to an AI reading (the native picture bound). */
const MAX_PICTURE_EDGE = 1024;
/** Room around the diagram, so its frame and printed coordinates stay in the picture. */
const MARGIN = 0.06;

/** Where a diagram is cut from a page picture, in its pixels, and the size it is drawn at. */
export type CropPlan = {
    left: number;
    top: number;
    width: number;
    height: number;
    outWidth: number;
    outHeight: number;
};

/**
 * The cut for `area` (page units) on a picture of `pictureWidth × pictureHeight` pixels: the box
 * with {@link MARGIN} of its size around it, kept inside the picture, drawn at most
 * {@link MAX_PICTURE_EDGE} px on its long edge.
 */
export function cropPlan(area: PageArea, pictureWidth: number, pictureHeight: number): CropPlan {
    const scaleX = pictureWidth / BOOK_PAGE_UNITS;
    const scaleY = pictureHeight / BOOK_PAGE_UNITS;
    const marginX = (area.x1 - area.x0) * MARGIN;
    const marginY = (area.y1 - area.y0) * MARGIN;
    const left = Math.max(0, (area.x0 - marginX) * scaleX);
    const top = Math.max(0, (area.y0 - marginY) * scaleY);
    const right = Math.min(pictureWidth, (area.x1 + marginX) * scaleX);
    const bottom = Math.min(pictureHeight, (area.y1 + marginY) * scaleY);
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    const scale = Math.min(1, MAX_PICTURE_EDGE / Math.max(width, height));
    return {
        left,
        top,
        width,
        height,
        outWidth: Math.max(1, Math.round(width * scale)),
        outHeight: Math.max(1, Math.round(height * scale)),
    };
}

/**
 * Cuts a diagram out of a rendered page (a JPEG data URL) and answers it as a JPEG data URL of at
 * most 1024 px on its long edge, with a little room around it.
 */
export async function cropDiagramPicture(pageDataUrl: string, area: PageArea): Promise<string> {
    const image = new Image();
    image.src = pageDataUrl;
    await image.decode();
    const { left, top, width, height, outWidth, outHeight } = cropPlan(
        area,
        image.naturalWidth,
        image.naturalHeight,
    );
    const canvas = document.createElement("canvas");
    canvas.width = outWidth;
    canvas.height = outHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, left, top, width, height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
}
