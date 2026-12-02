// SINGLE FILE ON PURPOSE: deployed by pasting index.ts into the Supabase
// dashboard editor, which does not upload sibling files. Any local import
// makes the bundle fail to boot and the endpoint hangs. Keep helpers inline.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ---------------------------------------------------------------- auth
async function isCronAuthorized(req: Request): Promise<boolean> {
  const authHeader = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  const cronSecretHeader = req.headers.get("x-cron-secret") || req.headers.get("X-Cron-Secret") || "";
  const cronToken = req.headers.get("x-cron-token") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const expectedCronSecret = Deno.env.get("CRON_SECRET") || "";
  if (serviceKey && authHeader === `Bearer ${serviceKey}`) return true;
  if (expectedCronSecret && cronSecretHeader === expectedCronSecret) return true;
  if (expectedCronSecret && authHeader === `Bearer ${expectedCronSecret}`) return true;
  if (!cronToken) return false;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const { data, error } = await supabase
    .from("internal_cron_tokens")
    .select("token")
    .eq("name", "generate-blog-post")
    .maybeSingle();

  if (error) {
    console.error("Could not validate generate-blog-post cron token:", error.message);
    return false;
  }
  return data?.token === cronToken;
}

function unauthorizedResponse(headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers: { ...headers, "Content-Type": "application/json" },
  });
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


function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 80);
}

function parseJsonContent(content: string): any {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

async function callOpenAIJson(prompt: string, schemaName: string, schema: Record<string, unknown>): Promise<any> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OPENAI_API_KEY missing");

  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You write practical SEO content for Launch. Return valid JSON only and follow the provided schema exactly.",
        },
        { role: "user", content: prompt },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: schemaName, strict: true, schema },
      },
      temperature: 0.65,
      max_tokens: 8000,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`OpenAI ${resp.status}: ${errText}`);
  }
  const json = await resp.json();
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenAI returned an empty response");
  return parseJsonContent(content);
}

async function generateBlogPost(requestBody: any) {
  try {
    const source = typeof requestBody?.source === "string" ? requestBody.source : "manual";
    const status = requestBody?.status === "draft" ? "draft" : "published";
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // 1. Gather platform context: trending products this week, popular tags, popular categories
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [productsRes, tagsRes, categoriesRes, recentPostsRes] = await Promise.all([
      supabase
        .from("products")
        .select("name, tagline, slug, launch_date")
        .eq("status", "launched")
        .gte("launch_date", weekAgo)
        .order("launch_date", { ascending: false })
        .limit(15),
      supabase.from("product_tags").select("name, slug").limit(30),
      supabase.from("product_categories").select("name").limit(20),
      supabase
        .from("blog_posts")
        .select("title, topic_seed")
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

    const trendingProducts = productsRes.data ?? [];
    const tags = tagsRes.data ?? [];
    const categories = categoriesRes.data ?? [];
    const recentTitles = (recentPostsRes.data ?? []).map((p) => p.title);

    // 2. Have AI pick a topic dynamically based on platform data
    const topicSelectionPrompt = `You are an SEO content strategist for Launch (trylaunch.ai), a product discovery platform for AI and tech products. It's a Product Hunt alternative.

Recent blog post titles (DO NOT duplicate these topics):
${recentTitles.map((t) => `- ${t}`).join("\n") || "(none yet)"}

Trending products launched this week on Launch:
${trendingProducts.map((p) => `- ${p.name}: ${p.tagline}`).join("\n")}

Popular tags on the platform: ${tags.map((t) => t.name).join(", ")}
Popular categories: ${categories.map((c) => c.name).join(", ")}

Pick ONE blog post topic that:
1. Targets a high-intent SEO keyword (founders/indie hackers/makers searching Google)
2. Is genuinely useful, not generic listicle filler
3. Naturally links to Launch products, categories, or tags
4. Has search demand (e.g., "how to launch on product hunt", "best AI tools for X", "indie hacker revenue strategies", "[trending category] tools 2026")
5. Is fresh — different angle from recent posts above

Pick the topic now.`;

    const topic = await callOpenAIJson(topicSelectionPrompt, "select_topic", {
      type: "object",
      properties: {
        title: { type: "string", description: "SEO-optimized blog post title (50-65 chars)" },
        target_keyword: { type: "string", description: "Primary SEO keyword to rank for" },
        angle: { type: "string", description: "The unique angle / hook for this article" },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "3-5 topic tags",
        },
      },
      required: ["title", "target_keyword", "angle", "tags"],
      additionalProperties: false,
    });
    console.log("Selected topic:", topic);

    // 3. Generate the full article
    const articlePrompt = `Write a complete, publish-ready SEO blog post for Launch (trylaunch.ai), a Product Hunt alternative for AI and tech products.

TITLE: ${topic.title}
TARGET KEYWORD: ${topic.target_keyword}
ANGLE: ${topic.angle}

QUALITY BAR (match this style — practical SEO content, similar to rankinpublic.xyz/blog):
- Plain-spoken, confident, direct. Short sentences. No fluff, no marketing jargon, no "In today's fast-paced world".
- Open with a concrete problem the reader feels (e.g. "Launching a new startup feels hard when no one knows your product exists.").
- Teach by example. Each section should answer one specific sub-question and give the reader something they can do today.
- Use simple language a non-native English founder can read easily. Vary sentence length. No purple prose.

STRUCTURE:
- 1400-1900 words total.
- Markdown only. Use ## for H2 sections and ### for H3 sub-sections. 8-12 H2 sections.
- First H2 should define the core concept ("What Is …"), then sections covering: why it matters, how to do it step by step, what to avoid, examples, and a final action-oriented section.
- Use short bulleted lists (3-6 items) where they help scannability. Bold key terms sparingly.
- Include the target keyword in: the H1 title, the first 100 words, at least one H2, and naturally 4-6 times across the body. Never keyword-stuff.
- Add an FAQ section near the end with 3-4 H3 questions and 2-3 sentence answers (great for SEO snippets).
- Final section should be a specific action heading (e.g. "Start Your Launch This Week"), NOT "Conclusion". End with a clear CTA paragraph linking to https://trylaunch.ai/submit.

INTERNAL LINKS (use as natural inline markdown links, not a link dump):
- https://trylaunch.ai/products (browse all products)
- https://trylaunch.ai/launches/today (today's launches)
- https://trylaunch.ai/submit (submit a product)
- https://trylaunch.ai/product-hunt-alternative (PH alternative page)
- https://trylaunch.ai/makers (top makers leaderboard)
- https://trylaunch.ai/pricing (Pro and Pass plans)
- Tag pages like https://trylaunch.ai/tag/[slug] using these real tags: ${tags.slice(0, 15).map((t) => t.slug).join(", ")}

REAL EXAMPLES — reference 2-3 of these trending products by name with a link, where it fits naturally:
${trendingProducts.slice(0, 8).map((p) => `  * ${p.name} (https://trylaunch.ai/launch/${p.slug}): ${p.tagline}`).join("\n")}

STRICT RULES:
- NO emojis anywhere.
- NO "Conclusion" header.
- NO promotional hype about Launch in every section — mention it where it earns its place.
- content_md MUST be RAW markdown only. Do NOT wrap in triple backticks/quotes. Do NOT prefix with "\`\`\`markdown". Start directly with the first paragraph or heading. Use real newline characters with a blank line between blocks.

Also produce: a 50-65 char meta_title, a 150-160 char meta_description, a 120-160 char excerpt, and a URL-friendly slug.

Return everything via the tool call.`;

    const article = await callOpenAIJson(articlePrompt, "publish_article", {
      type: "object",
      properties: {
        slug: { type: "string", description: "URL slug, lowercase-with-dashes, max 80 chars" },
        title: { type: "string" },
        meta_title: { type: "string", description: "SEO title tag, 50-65 chars" },
        meta_description: { type: "string", description: "Meta description, 150-160 chars" },
        excerpt: { type: "string", description: "Card preview, 120-160 chars" },
        content_md: { type: "string", description: "Full markdown article with real newlines and blank lines between blocks." },
      },
      required: ["slug", "title", "meta_title", "meta_description", "excerpt", "content_md"],
      additionalProperties: false,
    });

    // Strip any accidental wrapping fences/quotes from the markdown body.
    // Models sometimes wrap output in ```, ```markdown, ''', """, or even '''markdown.
    if (typeof article.content_md === "string") {
      let md = article.content_md.trim();
      // Run a few passes to peel off layered wrappers
      for (let i = 0; i < 5; i++) {
        const before = md;
        // Opening fence: ```, ''', """ (3+) optionally followed by 'markdown'/'md'
        md = md.replace(/^(?:`{3,}|'{3,}|"{3,})\s*(?:markdown|md)?\s*\r?\n?/i, "");
        // Trailing fence (3+)
        md = md.replace(/\r?\n?\s*(?:`{3,}|'{3,}|"{3,})\s*\.?\s*$/i, "");
        // Stray trailing fence with punctuation glued on (e.g. ". '''")
        md = md.replace(/[\s.]*(?:`{3,}|'{3,}|"{3,})\s*$/i, "");
        // Single/double stray matching quote wrappers around the WHOLE body
        if (/^["'](.|\n)+["']$/.test(md)) {
          const first = md[0];
          const last = md[md.length - 1];
          if (first === last) md = md.slice(1, -1).trim();
        }
        md = md.trim();
        if (md === before) break;
      }
      // Convert literal escape sequences to real characters (model sometimes
      // returns "\n" as the two-character string instead of a real newline).
      if (!md.includes("\n") || /\\n/.test(md)) {
        md = md.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\t/g, "  ");
      }
      // Ensure markdown block elements that ended up inline get their own line.
      // If headings (##, ###) or list markers appear mid-paragraph, insert breaks.
      md = md.replace(/([^\n])\s+(#{1,6}\s)/g, "$1\n\n$2");
      md = md.replace(/(#{1,6}[^\n]+?)\s+([A-Z][^\n#]*?)(?=\s+#{1,6}\s|$)/g, "$1\n\n$2");
      // Blank line after headings
      md = md.replace(/^(#{1,6}[^\n]+)\n(?!\n)/gm, "$1\n\n");
      // Break before numbered list items that got glued inline: " 1. " -> "\n1. "
      md = md.replace(/([.!?])\s+(\d{1,2}\.\s+\*\*)/g, "$1\n\n$2");
      // Collapse 3+ blank lines
      md = md.replace(/\n{3,}/g, "\n\n");
      article.content_md = md.trim();
    }

    // Validation: refuse to publish empty/tiny articles
    if (!article.content_md || article.content_md.trim().length < 500) {
      throw new Error(
        `Generated content too short (${article.content_md?.length ?? 0} chars). Refusing to publish.`,
      );
    }

    // Ensure slug uniqueness
    let finalSlug = slugify(article.slug || article.title);
    const { data: existing } = await supabase
      .from("blog_posts")
      .select("id")
      .eq("slug", finalSlug)
      .maybeSingle();
    if (existing) {
      finalSlug = `${finalSlug}-${Date.now().toString(36)}`;
    }

    // 4. Pure gradient artwork is generated AFTER insert (see below) so a slow or
    // failing image pipeline can never block publishing.


    const publishedAt = status === "published" ? new Date().toISOString() : null;

    // 4. Insert and auto-publish by default; callers can explicitly request draft.
    const { data: inserted, error: insertError } = await supabase
      .from("blog_posts")
      .insert({
        slug: finalSlug,
        title: article.title,
        meta_title: article.meta_title,
        meta_description: article.meta_description,
        excerpt: article.excerpt,
        content_md: article.content_md,
        cover_image_url: null,
        tags: topic.tags,
        topic_seed: topic.target_keyword,
        ai_generated: true,
        status,
        published_at: publishedAt,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    console.log("Generated blog post:", inserted.slug, status);

    // 5. Generate pure gradient artwork (hero / card / og) and attach it to the post.
    // Never fatal: a failure leaves the branded placeholder in place.
    const images = await attachImagesToPost(supabase, inserted).catch((error) => {
      console.error("Blog gradient failed:", error instanceof Error ? error.message : "Unknown error");
      return null;
    });

    // 6. Opportunistic sweep: re-image up to 2 older posts that still have no
    // artwork (image_prompt is only ever set by the image pipeline), so
    // the archive heals itself without any manual backfill button.
    try {
      const { data: stale } = await supabase
        .from("blog_posts")
        .select("id, slug, title, excerpt, content_md, tags, published_at")
        .is("image_prompt", null)
        .neq("id", inserted.id)
        .order("published_at", { ascending: false, nullsFirst: false })
        .limit(2);
      for (const post of stale || []) {
        try {
          await attachImagesToPost(supabase, post);
          console.log("Re-imaged older post:", post.slug);
        } catch (err) {
          console.error("Re-image failed for", post.slug, err);
        }
      }
    } catch (err) {
      console.error("Artwork sweep failed:", err);
    }


    return {
      success: true,
      slug: inserted.slug,
      title: inserted.title,
      status: inserted.status,
      cover_image_url: images?.hero ?? null,
      url: `https://trylaunch.ai/blog/${inserted.slug}`,
    };
  } catch (err) {
    console.error("generate-blog-post error:", err);
    throw err;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  if (!(await isCronAuthorized(req))) {
    return unauthorizedResponse(corsHeaders);
  }

  try {
    const requestBody = await req.json().catch(() => ({}));
    const source = typeof requestBody?.source === "string" ? requestBody.source : "manual";

    if (typeof requestBody?.reimagePostId === "string") {
      const supabase = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      const { data: post, error } = await supabase
        .from("blog_posts")
        .select("id, slug, title, excerpt, content_md, tags, published_at")
        .eq("id", requestBody.reimagePostId)
        .maybeSingle();
      if (error || !post) throw new Error("Blog post not found");

      const images = await attachImagesToPost(supabase, post);
      return new Response(JSON.stringify({ success: true, slug: post.slug, cover_image_url: images?.hero ?? null }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (source === "cron") {
      const job = generateBlogPost({ ...requestBody, source: "cron" });
      const observedJob = job
        .then((result) => {
          console.log("Queued cron blog generation finished:", result);
          return result;
        })
        .catch((err) => {
          console.error("Queued cron blog generation failed:", err);
          throw err;
        });
      const edgeRuntime = (globalThis as any).EdgeRuntime;

      if (typeof edgeRuntime?.waitUntil === "function") {
        edgeRuntime.waitUntil(observedJob);
        return new Response(
          JSON.stringify({ success: true, queued: true, status: "accepted" }),
          { status: 202, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const result = await observedJob;
      return new Response(JSON.stringify(result), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const result = await generateBlogPost(requestBody);
    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("generate-blog-post request error:", err);
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});

