// Paint image generation, run as a Netlify Edge Function.
// A regular Netlify function is cut off at 10 seconds, and Stable Image Core
// through Comfy usually takes longer than that. An edge function may wait up
// to 40 seconds for the image, so the request can finish.

// Only our own site may use this (and the paid image API behind it).
// Allowed: the live site, Netlify deploy previews of it, and local testing.
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === 'https://bci-emotion.netlify.app') return true;
  if (/^https:\/\/[a-z0-9-]+--bci-emotion\.netlify\.app$/.test(origin)) return true;
  if (/^http:\/\/localhost(:\d+)?$/.test(origin)) return true;
  return false;
}

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Every step on the Realism slider changes the prompt.
const STYLE = {
  1: ', loose expressive oil painting, heavy visible brushstrokes, abstract, painterly',
  2: ', impressionistic painting, soft edges, artistic interpretation',
  3: ', stylised illustration, painterly light, gentle detail',
  4: ', naturalistic rendering, photographic lighting, fine detail',
  5: ', photorealistic, highly detailed, professional photography, sharp focus',
};

export default async (request) => {
  if (!isAllowedOrigin(request.headers.get('origin'))) {
    return json(403, { error: 'Forbidden' });
  }
  if (request.method !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  let prompt, realism;
  try {
    ({ prompt, realism } = await request.json());
  } catch {
    return json(400, { error: 'Invalid request' });
  }
  if (!prompt) return json(400, { error: 'Prompt is required' });

  // Stability's image API moved to Comfy (stability.comfy.org).
  const apiKey = Netlify.env.get('COMFY_API_KEY');
  if (!apiKey) return json(500, { error: 'COMFY_API_KEY not configured' });

  const step = Math.min(5, Math.max(1, Number(realism) || 3));
  const form = new FormData();
  form.append('prompt', prompt + STYLE[step]);
  form.append('aspect_ratio', '1:1');
  // WebP is far smaller than PNG, so the picture reaches the page sooner.
  form.append('output_format', 'webp');

  // Stop at 35s so the page gets a readable error before the 40s edge limit.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  let response;
  try {
    response = await fetch('https://stability.comfy.org/v2beta/stable-image/generate/core', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json',
      },
      body: form,
    });
  } catch (e) {
    if (e.name === 'AbortError') {
      return json(504, { error: 'Image generation timed out. Please try again.' });
    }
    return json(502, { error: 'Could not reach the image service.' });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    console.error('Image API error:', response.status, text.slice(0, 300));
    return json(502, { error: `Image API error: ${response.status} - ${text.slice(0, 200)}` });
  }

  let data;
  try { data = JSON.parse(text); } catch { data = {}; }
  if (!data.image) return json(502, { error: 'No image generated' });

  return json(200, { image: `data:image/webp;base64,${data.image}` });
};

export const config = { path: '/api/generate' };
