import type { UserBookRecord } from '../../types';
import type { YearlyShelfEntry, YearlyShelfExportMode } from './yearlyBookshelf';
import { yearlyShelfCanvasLayout, fitShelfCover } from './yearlyBookshelf';
import { getActiveEdition } from './bookReadingState';
import { fetchRuntimeMediaDataUrl } from '../../platform/runtimeMedia';

interface Options {
  entries: readonly YearlyShelfEntry[];
  year: string;
  totalReads: number;
  totalTitles: number;
  part: number;
  partCount: number;
  partStart: number;
  mode: YearlyShelfExportMode;
  palette: { top: string; bottom: string; wood: string; accent: string };
  backgroundUrl: string;
  showRatings: boolean;
  showRereads: boolean;
  getBookDimensions: (book: UserBookRecord, index: number) => { height: number; width: number };
  stats?: { pages: number; averageRating: number };
}

async function loadImage(url: string) {
  const data = await fetchRuntimeMediaDataUrl(url);
  if (!data) throw new Error('No usable image bytes.');
  const image = new Image();
  image.src = data;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid image dimensions.');
  return image;
}

/** Monthly's existing gradient, spine, title and author card; constrain text
 * to its cover so even long names cannot overlap other books. */
function drawFallback(context: CanvasRenderingContext2D, book: UserBookRecord, x: number, y: number, width: number, height: number) {
  const fallback = context.createLinearGradient(x, y, x + width, y + height);
  fallback.addColorStop(0, '#76586d');
  fallback.addColorStop(1, '#30242d');
  context.fillStyle = fallback;
  context.fillRect(x, y, width, height);
  context.fillStyle = 'rgba(255,255,255,.16)';
  context.fillRect(x, y, 4, height);
  context.fillStyle = '#fff';
  context.font = '600 11px Arial, sans-serif';
  context.textAlign = 'center';
  const title = book.work.title.length > 18 ? `${book.work.title.slice(0, 17)}…` : book.work.title;
  context.fillText(title, x + width / 2, y + height / 2 - 5, width - 8);
  context.fillStyle = 'rgba(255,255,255,.68)';
  context.font = '9px Arial, sans-serif';
  const author = book.work.author.length > 18 ? `${book.work.author.slice(0, 17)}…` : book.work.author;
  context.fillText(author, x + width / 2, y + height / 2 + 13, width - 8);
  context.textAlign = 'left';
}

export async function createYearlyShelfPng(options: Options) {
  const { entries, year, totalReads, totalTitles, part, partCount, palette } = options;
  const { logicalWidth: width, logicalHeight: height, width: pixelWidth, height: pixelHeight, scale, columns, rows, slotWidth, rowHeight, margin, header } = yearlyShelfCanvasLayout(entries.length, Boolean(options.stats), options.mode);
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not prepare the yearly shelf image.');
  try {
    context.scale(scale, scale);
    const gradient = context.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, palette.top);
    gradient.addColorStop(1, palette.bottom);
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
    try {
      const background = await loadImage(options.backgroundUrl);
      const backgroundScale = Math.max(width / background.naturalWidth, height / background.naturalHeight);
      const drawWidth = background.naturalWidth * backgroundScale;
      const drawHeight = background.naturalHeight * backgroundScale;
      context.save();
      context.globalAlpha = 0.32;
      context.drawImage(background, (width - drawWidth) / 2, 0, drawWidth, drawHeight);
      context.restore();
    } catch { /* Same themed gradient fallback. */ }

    context.fillStyle = 'rgba(0,0,0,.18)';
    context.fillRect(0, 0, width, height);
    context.fillStyle = 'rgba(255,255,255,.62)';
    context.font = '600 24px Arial, sans-serif';
    context.fillText(partCount > 1 ? `${year} · PART ${part + 1} OF ${partCount}` : year, margin, 76);
    context.fillStyle = '#ffffff';
    context.font = '54px Georgia, serif';
    context.fillText('Your Reading Shelf', margin, 142);
    context.fillStyle = 'rgba(255,255,255,.58)';
    context.font = '22px Arial, sans-serif';
    context.fillText(partCount > 1 ? `Titles ${options.partStart + 1}–${options.partStart + entries.length} of ${totalTitles.toLocaleString()} · Finished this year.` : 'Every book here was finished in this year.', margin, 184);
    context.fillStyle = palette.accent;
    context.font = '700 22px Arial, sans-serif';
    context.textAlign = 'right';
    context.fillText(`${totalReads.toLocaleString()} completed reads`, width - margin, 88);
    context.textAlign = 'left';

    // Only eight decoded covers at a time; render in shelf order.
    for (let start = 0; start < entries.length; start += 8) {
      const batch = await Promise.all(entries.slice(start, start + 8).map(async (entry) => {
        const url = getActiveEdition(entry.book)?.coverUrl;
        let image: HTMLImageElement | undefined;
        try { if (url) image = await loadImage(url); } catch { /* Use the ordinary title-and-author cover. */ }
        return { ...entry, image };
      }));
      for (let offset = 0; offset < batch.length; offset++) {
        const { book, count, image } = batch[offset];
        const index = start + offset;
        const column = index % columns, row = Math.floor(index / columns);
        const shelfY = header + row * rowHeight + 165;
        const { height: uiHeight, width: uiWidth } = options.getBookDimensions(book, index);
        const bookHeight = Math.round(118 + (uiHeight - 82) * 1.15);
        const bookWidth = Math.max(64, Math.min(92, Math.round(bookHeight * (uiWidth / Math.max(uiHeight, 1)))));
        const x = margin + column * slotWidth + Math.max(0, (slotWidth - bookWidth - 11) / 2);
        const y = shelfY - bookHeight;
        context.save();
        context.shadowColor = 'rgba(0,0,0,.55)';
        context.shadowBlur = 16 * scale;
        context.shadowOffsetX = 6 * scale;
        context.shadowOffsetY = 8 * scale;
        if (image) {
          const fitted = fitShelfCover(image.naturalWidth, image.naturalHeight, bookWidth, bookHeight);
          context.drawImage(image, x + (bookWidth - fitted.width) / 2, shelfY - fitted.height, fitted.width, fitted.height);
        } else {
          drawFallback(context, book, x, y, bookWidth, bookHeight);
        }
        context.restore();

        const label = [options.showRatings && book.rating ? `★ ${book.rating}` : '', options.showRereads && count > 1 ? `×${count}` : ''].filter(Boolean).join(' · ');
        if (label) {
          context.fillStyle = 'rgba(0,0,0,.82)';
          context.font = '700 14px Arial, sans-serif';
          const badgeWidth = Math.min(bookWidth, Math.max(48, context.measureText(label).width + 12));
          context.fillRect(x + bookWidth - badgeWidth, shelfY - 25, badgeWidth, 25);
          context.fillStyle = '#f8d889';
          context.fillText(label, x + bookWidth - badgeWidth + 5, shelfY - 8, badgeWidth - 10);
        }
      }
    }
    for (let row = 0; row < rows; row++) {
      const shelfY = header + row * rowHeight + 165;
      context.fillStyle = palette.wood;
      context.fillRect(margin, shelfY, width - margin * 2, 16);
      context.fillStyle = 'rgba(0,0,0,.38)';
      context.fillRect(margin + 10, shelfY + 16, width - margin * 2 - 20, 8);
    }

    if (options.stats) {
      const statsY = header + rows * rowHeight + 32;
      context.fillStyle = 'rgba(0,0,0,.28)';
      context.fillRect(margin, statsY, width - margin * 2, 82);
      const stats = [
        [String(totalTitles), partCount > 1 ? 'Titles this year' : 'Titles on shelf'],
        [String(totalReads), partCount > 1 ? 'Reads this year' : 'Completed reads'],
        [options.stats.pages.toLocaleString(), 'Pages read'],
        [options.stats.averageRating ? options.stats.averageRating.toFixed(1) : '—', 'Average rating'],
      ];
      stats.forEach(([value, label], index) => {
        const x = margin + ((width - margin * 2) / 4) * (index + 0.5);
        context.textAlign = 'center';
        context.fillStyle = '#fff';
        context.font = '34px Georgia, serif';
        context.fillText(value, x, statsY + 38);
        context.fillStyle = 'rgba(255,255,255,.58)';
        context.font = '15px Arial, sans-serif';
        context.fillText(label, x, statsY + 64);
      });
      context.textAlign = 'left';
    }
    context.fillStyle = 'rgba(255,255,255,.48)';
    context.font = '600 17px Arial, sans-serif';
    context.textAlign = 'right';
    context.fillText('Created with Inkbound', width - margin, height - 22);
    context.textAlign = 'left';

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Could not create yearly shelf PNG.')), 'image/png', 1);
    });
    const suffix = partCount > 1 ? `-${options.mode === 'pages' ? 'page' : 'part'}-${part + 1}-of-${partCount}` : '';
    return { filename: `inkbound-reading-shelf-${year}${suffix}.png`, blob };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
