// Generate deterministic, pure gradient PNGs for blog posts.
//
// SINGLE FILE ON PURPOSE: this function is deployed by pasting index.ts into the
// Supabase dashboard editor, which does not upload sibling files. Any local
// import (./blog-image.ts, ../_shared/...) makes the bundle fail to boot and the
// endpoint hangs with no response at all. Keep everything inline.
//
// Modes:
//   { postId } | { slug }            -> single post
//   { backfill: true, limit, force } -> batch over posts missing artwork
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ---------------------------------------------------------------- auth
function isCronAuthorized(req: Request): boolean {
  const authHeader = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  const cronSecretHeader = req.headers.get("x-cron-secret") || req.headers.get("X-Cron-Secret") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const expectedCronSecret = Deno.env.get("CRON_SECRET") || "";
  if (serviceKey && authHeader === `Bearer ${serviceKey}`) return true;
  if (expectedCronSecret && cronSecretHeader === expectedCronSecret) return true;
  if (expectedCronSecret && authHeader === `Bearer ${expectedCronSecret}`) return true;
  return false;
}

// Allow signed-in admins (the /admin Blog tab) to trigger runs with their JWT.
async function isAdminAuthorized(req: Request): Promise<boolean> {
  const authHeader = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return false;
  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: userData, error } = await admin.auth.getUser(token);
    if (error || !userData?.user) return false;
    const { data: roleData } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id)
      .eq("role", "admin")
      .maybeSingle();
    return !!roleData;
  } catch {
    return false;
  }
}


// BEGIN PURE BLOG GRADIENTS: keep this block identical in both deployment files.
const BLOG_IMAGE_BUCKET = "blog-images";
const BLOG_GRADIENT_VERSION = "pure-gradient-v1";
const GRADIENT_PALETTES = [
  { name: "ocean", colors: ["#d3efff", "#a8c7f5", "#60d7f0"] },
  { name: "orchid", colors: ["#e1d8ff", "#c0bbf8", "#f4a8ea"] },
  { name: "citrus", colors: ["#d7f3c9", "#a8dfc2", "#fff1a1"] },
  { name: "sunset", colors: ["#ffe6b9", "#f6b5ad", "#ff9e9a"] },
  { name: "lagoon", colors: ["#c5f2eb", "#9dcbe4", "#8ce4db"] },
  { name: "coral", colors: ["#ffd4dd", "#eab8d7", "#ffd4a0"] },
  { name: "lime", colors: ["#e0f6a8", "#c0e2a9", "#f9ed89"] },
  { name: "indigo", colors: ["#d8ddff", "#c4b6e7", "#98bcff"] },
] as const;

async function gradientDesign(postId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(postId)) {
    throw new Error("A stable blog post UUID is required for its gradient");
  }
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${BLOG_GRADIENT_VERSION}:${postId}`)));
  const palette = GRADIENT_PALETTES[seed[0] % GRADIENT_PALETTES.length];
  const unit = (offset: number) => (seed[offset] * 256 + seed[offset + 1]) / 65535;
  const colors = palette.colors.map((hex, index) => [1, 3, 5].map((offset, channel) =>
    Math.max(80, Math.min(255, parseInt(hex.slice(offset, offset + 2), 16) + (seed[12 + index * 3 + channel] / 255 - 0.5) * 24)),
  ));
  return { palette: palette.name, colors, angle: unit(1) * Math.PI * 2,
    cx: unit(3) * 1.4 - 0.2, cy: unit(5) * 1.4 - 0.2, radius: 0.45 + unit(7) * 0.7,
    strength: 0.55 + unit(9) * 0.3 };
}

const PNG_CRC_TABLE = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const result = new Uint8Array(data.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) result[4 + i] = type.charCodeAt(i);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < data.length + 8; i++) crc = PNG_CRC_TABLE[(crc ^ result[i]) & 255] ^ (crc >>> 8);
  view.setUint32(data.length + 8, (crc ^ 0xffffffff) >>> 0);
  return result;
}

async function renderGradientPng(postId: string, width = 1200, height = 630) {
  const design = await gradientDesign(postId);
  const dx = Math.cos(design.angle), dy = Math.sin(design.angle);
  const span = Math.abs(dx) + Math.abs(dy);
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const ny = y / (height - 1);
    const left = [0, 0, 0];
    raw[y * stride] = 1; // PNG Sub filtering compresses smooth fields without changing pixels.
    for (let x = 0; x < width; x++) {
      const nx = x / (width - 1);
      const t = Math.max(0, Math.min(1, 0.5 + ((nx - 0.5) * dx + (ny - 0.5) * dy) / span));
      const distance = (nx - design.cx) ** 2 + (ny - design.cy) ** 2;
      const glow = Math.exp(-distance / (design.radius ** 2)) * design.strength;
      for (let channel = 0; channel < 3; channel++) {
        const base = design.colors[0][channel] * (1 - t) + design.colors[1][channel] * t;
        const value = Math.round(base * (1 - glow) + design.colors[2][channel] * glow);
        raw[y * stride + 1 + x * 3 + channel] = (value - left[channel] + 256) & 255;
        left[channel] = value;
      }
    }
  }
  const compressed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header[8] = 8; header[9] = 2; // Lossless RGB PNG; no text, shapes, textures or AI model.
  const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array())];
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).map(x => x.toString(16).padStart(2, "0")).join("");
  return { bytes, hash, palette: design.palette };
}

async function generateAndStoreBlogImages(supabase: any, post: { id: string }) {
  const image = await renderGradientPng(post.id);
  // A new versioned path preserves old artwork and avoids stale CDN/browser images.
  const path = `${BLOG_GRADIENT_VERSION}/${post.id}.png`;
  const bucket = supabase.storage.from(BLOG_IMAGE_BUCKET);
  const { error } = await bucket.upload(path, image.bytes, { contentType: "image/png", cacheControl: "31536000", upsert: true });
  if (error) throw new Error(`Gradient upload failed: ${error.message}`);
  const { data } = bucket.getPublicUrl(path);
  if (!data?.publicUrl) throw new Error("Gradient upload did not return a public URL");
  return { hero: data.publicUrl, card: data.publicUrl, og: data.publicUrl,
    prompt: `${BLOG_GRADIENT_VERSION}|post:${post.id}|palette:${image.palette}|sha256:${image.hash}` };
}

async function attachImagesToPost(supabase: any, post: { id: string }) {
  const set = await generateAndStoreBlogImages(supabase, post);
  const { data, error } = await supabase.from("blog_posts").update({
    cover_image_url: set.hero, card_image_url: set.card, og_image_url: set.og, image_prompt: set.prompt,
  }).eq("id", post.id).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Blog post no longer exists; gradient was not attached");
  return set;
}
// END PURE BLOG GRADIENTS


// ---------------------------------------------------------------- handler
const SELECT = "id, slug, title, published_at";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (!isCronAuthorized(req) && !(await isAdminAuthorized(req))) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const body = await req.json().catch(() => ({} as any));
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    if (body?.backfill || body?.auto) {
      // Keep batches bounded for image rendering and storage uploads.
      const limit = Math.max(1, Math.min(Math.floor(Number(body.limit) || 3), 4));
      // force mode rewrites posts that already have artwork, so the caller must
      // paginate — otherwise every round would re-render the same newest post.
      const offset = Math.max(Math.floor(Number(body.offset) || 0), 0);

      let query = supabase
        .from("blog_posts")
        .select(SELECT)
        .order("published_at", { ascending: false, nullsFirst: false })
        .range(offset, offset + limit - 1);
      // The normal sweep only fills missing images; force backfill replaces older artwork.
      if (!body.force) query = query.is("image_prompt", null);


      const { data: posts, error } = await query;
      if (error) throw error;


      const results: Array<{ slug: string; ok: boolean; error?: string }> = [];
      for (const post of posts || []) {
        try {
          await attachImagesToPost(supabase, post as any);
          results.push({ slug: (post as any).slug, ok: true });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Blog artwork failed for ${(post as any).slug}:`, message);
          results.push({ slug: (post as any).slug, ok: false, error: message });
        }
      }
      return json({
        success: results.every((r) => r.ok),
        version: BLOG_GRADIENT_VERSION,
        processed: results.length,
        succeeded: results.filter((r) => r.ok).length,
        results,
      });
    }

    let query = supabase.from("blog_posts").select(SELECT).limit(1);
    if (body?.postId) query = query.eq("id", body.postId);
    else if (body?.slug) query = query.eq("slug", body.slug);
    else return json({ error: "Provide postId, slug, or backfill: true" }, 400);

    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: "Post not found" }, 404);

    const set = await attachImagesToPost(supabase, data as any);
    return json({ success: true, version: BLOG_GRADIENT_VERSION, slug: (data as any).slug, ...set });
  } catch (err) {
    console.error("generate-blog-image error:", err);
    return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});

