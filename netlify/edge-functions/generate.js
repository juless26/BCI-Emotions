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

// Each step on the Realism slider sets the style. The style goes at the
// start of the prompt, where the model weighs it most, and a negative
// prompt names what to avoid. A few style words on the end were not enough:
// the model kept painting realistic pictures at the abstract end.
const STYLE = {
  1: {
    lead: 'Very loose impressionist painting in the manner of late Monet and Turner. The scene dissolves into broad, hazy strokes of color and light. Forms are blurred and only suggested, but the landscape and its main subject can still be made out. Subject: ',
    avoid: 'photograph, photorealistic, sharp focus, fine detail, crisp edges, clear outlines, 3d render, smooth shading, blocky shapes',
  },
  2: {
    lead: 'Impressionist oil painting with thick visible dabs of paint, soft blurred edges and loose shapes. Subject: ',
    avoid: 'photograph, photorealistic, sharp focus, fine detail, 3d render, smooth digital shading',
  },
  3: {
    lead: 'Painterly illustration with visible brushwork and gentle detail. Subject: ',
    avoid: 'photograph, photorealistic, 3d render',
  },
  4: {
    lead: 'Highly realistic painting, close to a photograph, with natural light and fine detail. Subject: ',
    avoid: 'abstract, cartoon, flat colors, rough brushstrokes',
  },
  5: {
    lead: 'Photograph. Photorealistic, natural light, sharp focus, true-to-life detail. Subject: ',
    avoid: 'painting, illustration, drawing, brushstrokes, cartoon, abstract',
  },
};

export default async (request) => {
  if (!isAllowedOrigin(request.headers.get('origin'))) {
    return json(403, { error: 'Forbidden' });
  }
  if (request.method !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  let prompt, realism, test;
  try {
    ({ prompt, realism, test } = await request.json());
  } catch {
    return json(400, { error: 'Invalid request' });
  }
  if (!prompt) return json(400, { error: 'Prompt is required' });

  // Stability's image API moved to Comfy (stability.comfy.org).
  const apiKey = Netlify.env.get('COMFY_API_KEY');
  if (!apiKey) return json(500, { error: 'COMFY_API_KEY not configured' });

  const step = Math.min(5, Math.max(1, Number(realism) || 3));

  // Tuning option: lets a test from the site try other style wording or a
  // Stable Diffusion 3.5 model without a new deploy. The page never sends it.
  // Remove once the slider styles are settled.
  const SD3_MODELS = ['sd3.5-large', 'sd3.5-large-turbo', 'sd3.5-medium', 'sd3.5-flash'];
  const lead = test && typeof test.lead === 'string' ? test.lead : STYLE[step].lead;
  const avoid = test && typeof test.avoid === 'string' ? test.avoid : STYLE[step].avoid;
  const model = test && SD3_MODELS.includes(test.model) ? test.model : null;
  const preset = test && typeof test.preset === 'string' ? test.preset
    : (step === 5 ? 'photographic' : null);

  const form = new FormData();
  form.append('prompt', lead + prompt);
  if (avoid) form.append('negative_prompt', avoid);
  if (model) form.append('model', model);
  // The service's own photographic style pushes the top step to a real photo look.
  if (preset) form.append('style_preset', preset);
  form.append('aspect_ratio', '1:1');
  // WebP is far smaller than PNG, so the picture reaches the page sooner.
  form.append('output_format', 'webp');

  // Stop at 35s so the page gets a readable error before the 40s edge limit.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  let response;
  try {
    const route = model ? 'sd3' : 'core';
    response = await fetch(`https://stability.comfy.org/v2beta/stable-image/generate/${route}`, {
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
