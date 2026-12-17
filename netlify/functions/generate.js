// Only our own site may use this function (and the paid image API behind it).
// Allowed: the live site, Netlify deploy previews of it, and local testing.
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === 'https://bci-emotion.netlify.app') return true;
  if (/^https:\/\/[a-z0-9-]+--bci-emotion\.netlify\.app$/.test(origin)) return true;
  if (/^http:\/\/localhost(:\d+)?$/.test(origin)) return true;
  return false;
}

exports.handler = async (event, context) => {
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin;
  if (!isAllowedOrigin(origin)) {
    return {
      statusCode: 403,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Forbidden' })
    };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  try {
    const { prompt, realism } = JSON.parse(event.body);
    if (!prompt) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Prompt is required' }) };
    }

    // Stability's image API moved to Comfy (stability.comfy.org) and the old
    // api.stability.ai routes now answer 410. Comfy wants its own key.
    const apiKey = process.env.COMFY_API_KEY;
    if (!apiKey) {
      return { statusCode: 500, body: JSON.stringify({ error: 'COMFY_API_KEY not configured' }) };
    }

    // Every step on the slider changes the prompt. Previously only 1-2 and 5
    // did, so dragging between 2, 3 and 4 asked for exactly the same picture
    // and the control looked broken.
    const STYLE = {
      1: ', loose expressive oil painting, heavy visible brushstrokes, abstract, painterly',
      2: ', impressionistic painting, soft edges, artistic interpretation',
      3: ', stylised illustration, painterly light, gentle detail',
      4: ', naturalistic rendering, photographic lighting, fine detail',
      5: ', photorealistic, highly detailed, professional photography, sharp focus',
    };
    const step = Math.min(5, Math.max(1, Number(realism) || 3));
    const enhancedPrompt = prompt + STYLE[step];

    // Abort before Netlify's 10s synchronous-function ceiling so the caller
    // gets a readable JSON error instead of a platform 502 with an HTML body.
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 8500);

    // Stable Image Core, the successor to SDXL, served through Comfy.
    // Same paths and form fields as Stability's own API.
    const form = new FormData();
    form.append('prompt', enhancedPrompt);
    form.append('aspect_ratio', '1:1');
    form.append('output_format', 'png');

    let response;
    try {
      response = await fetch('https://stability.comfy.org/v2beta/stable-image/generate/core', {
        signal: controller.signal,
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Accept': 'application/json'
        },
        body: form
      });
    } catch (e) {
      if (e.name === 'AbortError') {
        return {
          statusCode: 504,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Image generation timed out. Please try again.' })
        };
      }
      throw e;
    } finally {
      clearTimeout(abortTimer);
    }

    const responseData = await response.json();

    if (!response.ok) {
      console.error('Stability API error:', response.status, responseData);
      throw new Error(`Stability API error: ${response.status} - ${JSON.stringify(responseData).substring(0, 200)}`);
    }

    if (!responseData.image) {
      throw new Error('No image generated');
    }

    const imageBase64 = `data:image/png;base64,${responseData.image}`;

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageBase64 })
    };
  } catch (error) {
    console.error('Error:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: error.message || 'Server error' })
    };
  }
};
