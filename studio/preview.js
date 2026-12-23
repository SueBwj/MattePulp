const tones = { Original: [0, 0, 0], LightWarm: [14, 3, -18], WarmPaper: [30, 6, -38] };

function drawHills(svg) {
  // Draw a contour illustration directly in the sample page.
  for (let i = 0; i < 54; i++) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    let d = '';
    for (let x = 0; x <= 600; x += 2) {
      const t = i / 54;
      const y =
        43 +
        101 * t +
        (1 - t) *
          (24 * Math.sin(x / 61 + 3 * t) +
            11 * Math.cos(x / 24 + t) +
            22 * Math.cos(x / 140 + 5) +
            1.3 * Math.sin(x / 4 + i / 9));
      d += (x ? 'L' : 'M') + x + ' ' + y.toFixed(1);
    }
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', 0.6 + i / 70);
    path.setAttribute('opacity', 0.42 + i / 100);
    svg.append(path);
  }
}

// The source image already includes the maximum paper opacity.
function paperRenderer(sheet, canvas) {
  let pattern, renderedImage, renderedTone;
  return function drawPaper(image, tone, opacity) {
    const ctx = canvas.getContext('2d');
    if (image !== renderedImage || tone !== renderedTone) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 512;
      const brush = tile.getContext('2d');
      brush.drawImage(image, 0, 0);
      if (tone !== 'Original') {
        const pixels = brush.getImageData(0, 0, 512, 512);
        const shifts = tones[tone];
        for (let i = 0; i < pixels.data.length; i += 4) {
          for (let c = 0; c < 3; ++c) pixels.data[i + c] += shifts[c];
        }
        brush.putImageData(pixels, 0, 0);
      }
      pattern = ctx.createPattern(tile, 'repeat');
      renderedTone = tone;
      renderedImage = image;
    }
    const width = Math.round(sheet.clientWidth * devicePixelRatio);
    const height = Math.round(sheet.clientHeight * devicePixelRatio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = pattern;
    ctx.globalAlpha = opacity;
    ctx.fillRect(0, 0, width, height);
  };
}
