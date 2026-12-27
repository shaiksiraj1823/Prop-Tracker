// Browser-side image compression before uploading to Supabase Storage.
// Converts heavy PNG/JPEG chart screenshots (1–3 MB) into crisp WebP (~70–140 KB),
// stretching Supabase's 1 GB free file storage to ~10,000+ trade charts.

export async function compressChartToWebP(file, maxWidth = 1600, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Compression failed.'));
              return;
            }
            const dataUrl = canvas.toDataURL('image/webp', quality);
            resolve({
              blob,
              dataUrl,
              sizeKb: Math.round(blob.size / 1024),
              ext: blob.type === 'image/webp' ? 'webp' : 'jpg'
            });
          },
          'image/webp',
          quality
        );
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
