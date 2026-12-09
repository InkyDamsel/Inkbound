import type { YearlyShelfEntry } from './yearlyBookshelf';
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
  palette: { top: string; bottom: string; wood: string; accent: string };
  backgroundUrl: string;
  showRatings: boolean;
  showRereads: boolean;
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

export async function createYearlyShelfPng(options: Options) {
  const { entries, year, totalReads, totalTitles, part, partCount, palette } = options;
  const { width, height, columns, rows, slotWidth, rowHeight, margin, header } = yearlyShelfCanvasLayout(entries.length);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the yearly shelf image.');
  let fallbackCount = 0;
  try {
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, palette.top);
    gradient.addColorStop(1, palette.bottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    try {
      const background = await loadImage(options.backgroundUrl);
      const scale = Math.max(width / background.naturalWidth, height / background.naturalHeight);
      ctx.save();
      ctx.globalAlpha = .25;
      ctx.drawImage(background, (width - background.naturalWidth * scale) / 2, 0, background.naturalWidth * scale, background.naturalHeight * scale);
      ctx.restore();
    } catch { /* Gradient remains the fallback. */ }
    ctx.fillStyle = '#fff';
    ctx.font = '44px Georgia, serif';
    ctx.fillText(`${year} · Your Reading Shelf`, margin, 68, width - margin * 2);
    ctx.font = '22px Arial, sans-serif';
    ctx.fillStyle = palette.accent;
    ctx.fillText(`${totalReads.toLocaleString()} completed reads · ${totalTitles.toLocaleString()} titles`, margin, 112, width - margin * 2);
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.font = '18px Arial, sans-serif';
    ctx.fillText(partCount > 1 ? `Part ${part + 1} of ${partCount} · ${entries.length} titles on this image` : 'A year of stories, one shelf at a time.', margin, 148, width - margin * 2);

    // Bound decoded image memory; each batch is drawn before the next begins.
    for (let start = 0; start < entries.length; start += 8) {
      await Promise.all(entries.slice(start, start + 8).map(async ({ book, count }, offset) => {
        const index = start + offset;
        const column = index % columns, row = Math.floor(index / columns);
        const shelfY = header + (row + 1) * rowHeight - 18;
        const boxWidth = slotWidth - 18, boxHeight = rowHeight - 38;
        const centerX = margin + (column + .5) * slotWidth;
        const url = getActiveEdition(book)?.coverUrl;
        let image: HTMLImageElement | undefined;
        try { if (url) image = await loadImage(url); } catch { /* labeled fallback */ }
        if (image) {
          const fitted = fitShelfCover(image.naturalWidth, image.naturalHeight, boxWidth, boxHeight);
          ctx.drawImage(image, centerX - fitted.width / 2, shelfY - fitted.height, fitted.width, fitted.height);
        } else {
          fallbackCount += 1;
          const x = centerX - boxWidth / 2, y = shelfY - boxHeight;
          ctx.fillStyle = '#60495a';
          ctx.fillRect(x, y, boxWidth, boxHeight);
          ctx.fillStyle = '#f8eae0';
          ctx.textAlign = 'center';
          ctx.font = 'bold 12px Georgia, serif';
          const words = book.work.title.match(/.{1,15}(?:\s|$)|.{1,15}/g) ?? [book.work.title];
          words.slice(0, 4).forEach((word, i) => ctx.fillText(word.trim(), centerX, y + 20 + i * 15, boxWidth - 8));
          ctx.textAlign = 'left';
        }
        const label = [options.showRatings && book.rating ? `★ ${book.rating}` : '', options.showRereads && count > 1 ? `×${count}` : ''].filter(Boolean).join(' · ');
        if (label) {
          ctx.font = 'bold 12px Arial, sans-serif';
          const badgeWidth = Math.min(boxWidth, ctx.measureText(label).width + 8);
          ctx.fillStyle = 'rgba(0,0,0,.88)';
          ctx.fillRect(centerX - badgeWidth / 2, shelfY - 17, badgeWidth, 17);
          ctx.fillStyle = '#f8d889';
          ctx.textAlign = 'center';
          ctx.fillText(label, centerX, shelfY - 4, badgeWidth - 4);
          ctx.textAlign = 'left';
        }
      }));
    }
    for (let row = 0; row < rows; row++) {
      const y = header + (row + 1) * rowHeight - 18;
      ctx.fillStyle = palette.wood;
      ctx.fillRect(margin, y, width - margin * 2, 10);
      ctx.fillStyle = 'rgba(0,0,0,.4)';
      ctx.fillRect(margin + 4, y + 10, width - margin * 2 - 8, 5);
    }
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.font = '17px Arial, sans-serif';
    if (options.stats) ctx.fillText(`${options.stats.pages.toLocaleString()} pages read · Average rating ${options.stats.averageRating ? options.stats.averageRating.toFixed(1) : '—'}`, margin, height - 57, width - margin * 2);
    ctx.fillText('Created with Inkbound', margin, height - 30);
    if (fallbackCount) {
      ctx.textAlign = 'right';
      ctx.fillText(`${fallbackCount} cover(s) unavailable · title cards shown`, width - margin, height - 30, width / 2 - margin);
      ctx.textAlign = 'left';
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Could not create yearly shelf PNG.')), 'image/png');
    });
    const suffix = partCount > 1 ? `-part-${part + 1}-of-${partCount}` : '';
    return { filename: `inkbound-reading-shelf-${year}${suffix}.png`, blob, fallbackCount };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
