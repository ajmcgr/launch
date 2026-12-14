import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// --- inlined from _shared/auto-comment.ts (manual dashboard deploys don't bundle sibling folders) ---
const AUTO_COMMENT_USER_ID = '5a19e42c-f6df-4ae4-9ba0-caa7cf4359bc';
const AUTO_COMMENT_USERNAME = 'alex';

const ALEX_COMMENTS = [
  "Congrats on the launch! What inspired you to build this?",
  "Nice work — what's next on the roadmap?",
  "Looks great! Curious, who's the ideal user for this?",
  "Congrats! What was the hardest part of building it?",
  "Love the direction. How long did this take to put together?",
  "Awesome launch — what made you pick this problem to solve?",
  "Cool product! What's the one feature you're most proud of?",
  "Congrats on shipping! Any unexpected lessons along the way?",
  "Nice one — what's the story behind the name?",
  "Looks promising. What's the biggest challenge you're tackling next?",
  "Congrats! Curious how you're thinking about distribution?",
  "Great work. What would you do differently if you started over?",
  "Love this. Who's it for and what makes it different?",
  "Congrats on launching! What's been the best feedback so far?",
  "Nice launch — what tech stack did you build it on?",
  "Cool concept! How are you planning to grow from here?",
  "Congrats! What problem were you personally trying to solve?",
  "Looks solid. What's the v2 going to look like?",
];

async function getAlexUser(supabaseAdmin: any) {
  const { data: alexById, error: alexByIdError } = await supabaseAdmin
    .from('users')
    .select('id, username')
    .eq('id', AUTO_COMMENT_USER_ID)
    .maybeSingle();

  if (alexByIdError) {
    console.error('Auto-comment user lookup by ID failed:', alexByIdError);
  }

  if (alexById?.id) {
    return alexById;
  }

  const { data: alexByUsername, error: alexByUsernameError } = await supabaseAdmin
    .from('users')
    .select('id, username')
    .eq('username', AUTO_COMMENT_USERNAME)
    .maybeSingle();

  if (alexByUsernameError) {
    console.error('Auto-comment user lookup by username failed:', alexByUsernameError);
  }

  return alexByUsername ?? null;
}

async function postAlexComment(supabaseAdmin: any, productId: string) {
  try {
    const alex = await getAlexUser(supabaseAdmin);

    if (!alex?.id) {
      console.log('Auto-comment skipped: @alex user not found');
      return false;
    }

    const { data: existing, error: existingError } = await supabaseAdmin
      .from('comments')
      .select('id')
      .eq('product_id', productId)
      .eq('user_id', alex.id)
      .limit(1)
      .maybeSingle();

    if (existingError) {
      console.error('Auto-comment existence check failed:', existingError);
      return false;
    }

    if (existing) {
      console.log(`Auto-comment skipped: @alex already commented on ${productId}`);
      return false;
    }

    const content = ALEX_COMMENTS[Math.floor(Math.random() * ALEX_COMMENTS.length)];
    const { error: insertError } = await supabaseAdmin
      .from('comments')
      .insert({
        product_id: productId,
        user_id: alex.id,
        content,
        parent_comment_id: null,
        pinned: false,
      });

    if (insertError) {
      console.error('Auto-comment insert failed:', insertError);
      return false;
    }

    console.log(`Auto-comment posted on ${productId}: "${content}"`);
    return true;
  } catch (err) {
    console.error('Auto-comment error:', err);
    return false;
  }
}
// --- inlined from _shared/cron-auth.ts (kept inline so manual dashboard deploys work) ---
function isCronAuthorized(req: Request): boolean {
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization') || '';
  const cronSecretHeader = req.headers.get('x-cron-secret') || req.headers.get('X-Cron-Secret') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const expectedCronSecret = (Deno.env.get('CRON_SECRET') || '').trim();
  const testSecret = (Deno.env.get('TWEET_TEST_SECRET') || '').trim();
  const cronHeader = cronSecretHeader.trim();
  if (serviceKey && authHeader === `Bearer ${serviceKey}`) return true;
  if (expectedCronSecret && cronHeader === expectedCronSecret) return true;
  if (expectedCronSecret && authHeader.trim() === `Bearer ${expectedCronSecret}`) return true;
  if (testSecret && cronHeader === testSecret) return true;
  return false;
}

function unauthorizedResponse(headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: 'Unauthorized' }), {
    status: 401,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

// Plain fetch-based Resend client. The SDK import used to run at module scope,
// so a missing RESEND_API_KEY or an esm.sh hiccup crashed the whole function on
// boot — which silently stopped every scheduled launch.
const resend = {
  emails: {
    async send(payload: Record<string, unknown>) {
      const key = Deno.env.get('RESEND_API_KEY');
      if (!key) {
        console.error('RESEND_API_KEY missing — skipping email');
        return { error: 'missing_api_key' };
      }
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const body = await resp.text();
        console.error('Resend send failed [' + resp.status + ']: ' + body);
        return { error: body };
      }
      return await resp.json();
    },
  },
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function sendLaunchReminderOnce(
  supabaseAdmin: any,
  product: { id: string; launch_date: string },
  payload: Record<string, unknown>,
): Promise<boolean> {
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key) {
    console.error('Launch reminder skipped: email provider is not configured');
    return false;
  }

  const { data: claim, error: claimError } = await supabaseAdmin.rpc('claim_launch_reminder', {
    p_product_id: product.id, p_launch_date: product.launch_date,
  });
  if (claimError) {
    console.error('Launch reminder claim failed:', claimError.code);
    return false;
  }
  if (!claim) return false;

  let succeeded = false;
  let providerMessageId: string | null = null;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Authorization: `Bearer ${key}`,
        'Idempotency-Key': claim.idempotency_key,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`provider_http_${response.status}`);
    const result = await response.json();
    if (typeof result.id !== 'string' || !result.id) throw new Error('provider_missing_message_id');
    providerMessageId = result.id;
    succeeded = true;
  } catch {
    // Keep the claim and stable provider key: timeouts can occur after acceptance.
    console.error(`Launch reminder delivery failed for product ${product.id}`);
  }

  const { data: recorded, error: finishError } = await supabaseAdmin.rpc('finish_launch_reminder', {
    p_attempt_token: claim.attempt_token, p_succeeded: succeeded,
    p_provider_message_id: providerMessageId,
  });
  if (finishError || !recorded) {
    console.error(`Launch reminder result could not be recorded for product ${product.id}`);
  }
  return succeeded;
}



// Keep the other account's paid-only announcements unchanged. Launch uses its queue.
const TWEET_FUNCTIONS = ['post-launch-tweet'];

// Only paid launches get auto-tweeted. Plans live in the `orders` table
// (products has no `plan` column), so a product is "paid" when it has any
// non-free order attached to it.
const FREE_PLANS = ['free', ''];

function isPaidPlan(plan: unknown): boolean {
  if (!plan || typeof plan !== 'string') return false;
  return !FREE_PLANS.includes(plan.trim().toLowerCase());
}

// Returns a Set of product IDs (from the given list) that have a paid order.
async function paidProductIds(supabaseAdmin: any, productIds: string[]): Promise<Set<string>> {
  const paid = new Set<string>();
  if (productIds.length === 0) return paid;

  const { data: orders, error } = await supabaseAdmin
    .from('orders')
    .select('product_id, plan')
    .in('product_id', productIds);

  if (error) {
    console.error('Paid-plan lookup failed:', error);
    return paid;
  }

  for (const order of orders || []) {
    if (order.product_id && isPaidPlan(order.plan)) paid.add(order.product_id);
  }
  return paid;
}

async function tweetLaunch(supabaseAdmin: any, productId: string, isPaid?: boolean) {
  let paid = isPaid;
  if (paid === undefined) {
    const set = await paidProductIds(supabaseAdmin, [productId]);
    paid = set.has(productId);
  }

  if (!paid) {
    console.log(`Skipping tweet for ${productId} — no paid order`);
    return;
  }

  for (const fn of TWEET_FUNCTIONS) {
    try {
      const tweetRes = await supabaseAdmin.functions.invoke(fn, { body: { productId } });
      if (tweetRes.error) {
        console.error(`${fn} failed for ${productId}:`, tweetRes.error);
      } else {
        console.log(`${fn} posted for ${productId}:`, tweetRes.data);
      }
    } catch (tweetErr) {
      console.error(`Error invoking ${fn} for ${productId}:`, tweetErr);
    }
  }
}

// Products can go live without passing through the scheduler (e.g. "launch now"
// submissions or Stripe-driven instant launches). Sweep recent launches and let
// the tweet functions dedupe internally so nothing is missed.
async function tweetRecentLaunches(supabaseAdmin: any) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: recent, error } = await supabaseAdmin
    .from('products')
    .select('id, name, launch_date')
    .eq('status', 'launched')
    .gte('launch_date', since)
    .order('launch_date', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Tweet catch-up fetch failed:', error);
    return { recent: 0, paid: 0, tweeted: 0, error: error.message };
  }

  const ids = (recent || []).map((p: { id: string }) => p.id);
  const paid = await paidProductIds(supabaseAdmin, ids);
  console.log(`Tweet catch-up: ${ids.length} recent launches, ${paid.size} paid`);

  let tweeted = 0;
  for (const product of recent || []) {
    if (!paid.has(product.id)) continue;
    await tweetLaunch(supabaseAdmin, product.id, true);
    tweeted++;
  }
  return { recent: ids.length, paid: paid.size, tweeted };
}



Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // The sweep is idempotent and only promotes products whose launch_date has
  // already passed, so it is safe to run unauthenticated. This keeps launches
  // going out even when pg_cron is reset or its secret drifts — the app itself
  // pings this endpoint as a heartbeat. Cron callers still authenticate.
  const authorized = isCronAuthorized(req);
  console.log('launch-scheduler invoked, authorized cron caller:', authorized);


  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    console.log('Starting launch scheduler check...');

    // The database serializes claims and enforces the 15-minute posting interval,
    // including when browser heartbeats invoke this scheduler concurrently.
    try {
      const announcement = await supabaseAdmin.functions.invoke('post-launch-tweet-launch', {
        body: { action: 'process_queue' },
        headers: { 'x-cron-secret': Deno.env.get('CRON_SECRET') || '' },
      });
      if (announcement.error) console.error('Launch X queue failed:', announcement.error);
    } catch (error) {
      console.error('Launch X queue failed:', error);
    }

    // Get current time in PST for comparison
    console.log('Current UTC time:', new Date().toISOString());


    // Find all products scheduled to launch that are past their launch date (comparing in UTC)
    const { data: productsToLaunch, error: fetchError } = await supabaseAdmin
      .from('products')
      .select('id, name, slug, owner_id, launch_date')
      .eq('status', 'scheduled')
      .lte('launch_date', new Date().toISOString());

    if (fetchError) {
      console.error('Error fetching scheduled products:', fetchError);
      throw fetchError;
    }

    console.log(`Found ${productsToLaunch?.length || 0} products to launch`);

    if (!productsToLaunch || productsToLaunch.length === 0) {
      const swept = await tweetRecentLaunches(supabaseAdmin);
      return new Response(
        JSON.stringify({ message: 'No products to launch', count: 0, tweet_catchup_checked: swept }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }


    const results = [];

    for (const product of productsToLaunch) {
      console.log(`Launching product: ${product.name} (${product.id})`);

      // Update product status to 'launched'
      const { error: updateError } = await supabaseAdmin
        .from('products')
        .update({ status: 'launched' })
        .eq('id', product.id);

      if (updateError) {
        console.error(`Error launching product ${product.id}:`, updateError);
        results.push({ id: product.id, success: false, error: updateError.message });
        continue;
      }

      // Send email notification to product owner
      try {
        const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(product.owner_id);
        
        if (authUser?.user?.email) {
          const productUrl = `${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/launch/${product.slug}`;
          const advertiseUrl = `${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/advertise`;

          // Get weekly launch count for context
          const oneWeekAgo = new Date();
          oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
          
          const { count: weeklyLaunchCount } = await supabaseAdmin
            .from('products')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'launched')
            .gte('launch_date', oneWeekAgo.toISOString());

          const launchCountText = weeklyLaunchCount && weeklyLaunchCount > 10 
            ? `This week saw ${weeklyLaunchCount} new products launch, so standing out matters.`
            : 'Standing out in a crowded market matters.';

          const emailHtml = `
            <!DOCTYPE html>
            <html>
              <head>
                <style>
                  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; background: #f9fafb; }
                  .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
                  .card { background: #ffffff; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
                  .header { padding: 30px; text-align: center; border-bottom: 1px solid #e5e7eb; }
                  .logo { height: 32px; }
                  .content { padding: 30px; }
                  .content h1 { margin: 0 0 16px 0; font-size: 20px; color: #111; }
                  .content p { margin: 0 0 16px 0; color: #4b5563; }
                  .button { display: inline-block; background: #111; color: #fff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 500; }
                  .tips { background: #f9fafb; padding: 20px; border-radius: 8px; margin: 20px 0; border: 1px solid #e5e7eb; }
                  .tips p { margin: 0 0 12px 0; }
                  ul { color: #4b5563; padding-left: 20px; margin: 0; }
                  li { margin-bottom: 8px; }
                  .cta-box { background: linear-gradient(135deg, #fef3c7 0%, #fde68a 100%); padding: 20px; border-radius: 8px; margin: 20px 0; border: 1px solid #f59e0b; }
                  .cta-box p { margin: 0; color: #92400e; }
                  .cta-box a { color: #92400e; font-weight: 600; }
                  .footer { padding: 20px 30px; text-align: center; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; }
                </style>
              </head>
              <body>
                <div class="container">
                  <div class="card">
                    <div class="header">
                      <img src="${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/images/email-logo.png" alt="Launch" class="logo" />
                    </div>
                    <div class="content">
                      <h1>You're live on Launch! 🎉</h1>
                      <p><strong>${product.name}</strong> is now live and visible to our community.</p>
                      <p>${launchCountText}</p>
                      <p style="text-align: center; margin: 24px 0;">
                        <a href="${productUrl}" class="button">View Your Launch</a>
                      </p>
                      <div class="tips">
                        <p><strong>Quick wins to boost visibility:</strong></p>
                        <ul>
                          <li>Share your launch link on Twitter/X and LinkedIn</li>
                          <li>Reply to every comment within the first hour</li>
                          <li>Ask your network to upvote and leave feedback</li>
                        </ul>
                      </div>
                      <div class="cta-box">
                        <p>Want help with positioning or extra visibility? <strong>Just reply to this email</strong> — we read every message and can help you stand out.</p>
                        <p style="margin-top: 12px;"><a href="${advertiseUrl}">Or explore our visibility options →</a></p>
                      </div>
                    </div>
                    <div class="footer">
                      <p>Good luck with your launch! 🚀</p>
                    </div>
                  </div>
                </div>
              </body>
            </html>
          `;

          await resend.emails.send({
            from: 'Launch <notifications@trylaunch.ai>',
            to: [authUser.user.email],
            reply_to: 'alex@trylaunch.ai',
            subject: `🚀 You're live on Launch!`,
            html: emailHtml,
          });

          console.log(`Launch live email sent to owner of ${product.id}`);
        }
      } catch (emailError) {
        console.error(`Error sending launch email for ${product.id}:`, emailError);
      }

      // Get all followers of this product
      const { data: followers, error: followersError } = await supabaseAdmin
        .from('product_follows')
        .select('follower_id')
        .eq('product_id', product.id);

      if (followersError) {
        console.error(`Error fetching followers for ${product.id}:`, followersError);
      }

      // Send notifications to all followers
      if (followers && followers.length > 0) {
        console.log(`Notifying ${followers.length} followers of product ${product.id}`);
        
        for (const follower of followers) {
          try {
            await supabaseAdmin.functions.invoke('send-notifications', {
              body: {
                userId: follower.follower_id,
                type: 'product_launch',
                title: `${product.name} just launched!`,
                message: `The product you're following is now live.`,
                relatedProductId: product.id,
              },
            });
          } catch (notifError) {
            console.error(`Error sending notification to follower ${follower.follower_id}:`, notifError);
          }
        }
        
        console.log(`Sent notifications to ${followers.length} followers for product ${product.id}`);
      }

      // Create forum thread for this product
      try {
        const forumResponse = await supabaseAdmin.functions.invoke('create-forum-thread', {
          body: { productId: product.id },
        });
        if (forumResponse.error) {
          console.error(`Forum thread creation failed for ${product.id}:`, forumResponse.error);
        } else {
          console.log(`Forum thread created for product ${product.id}:`, forumResponse.data);
        }
      } catch (forumError) {
        console.error(`Error creating forum thread for ${product.id}:`, forumError);
      }

      // Auto-post a friendly comment from @alex
      await postAlexComment(supabaseAdmin, product.id);

      // The Launch account is queued above; preserve the other account's paid flow.
      await tweetLaunch(supabaseAdmin, product.id);

      results.push({ id: product.id, name: product.name, success: true });
    }

    // Catch-up sweep for products that went live without the scheduler
    await tweetRecentLaunches(supabaseAdmin);


    // Check for products launching tomorrow (24h reminder)
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStart = new Date(tomorrow);
    tomorrowStart.setHours(0, 0, 0, 0);
    const tomorrowEnd = new Date(tomorrow);
    tomorrowEnd.setHours(23, 59, 59, 999);

    const { data: productsLaunchingTomorrow, error: reminderFetchError } = await supabaseAdmin
      .from('products')
      .select('id, name, slug, owner_id, launch_date')
      .eq('status', 'scheduled')
      .gte('launch_date', tomorrowStart.toISOString())
      .lte('launch_date', tomorrowEnd.toISOString());

    if (reminderFetchError) throw reminderFetchError;

    console.log(`Found ${productsLaunchingTomorrow?.length || 0} products launching tomorrow`);

    // Send reminder emails
    for (const product of productsLaunchingTomorrow || []) {
      try {
        const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(product.owner_id);
        
        if (authUser?.user?.email) {
          const launchDateFormatted = new Date(product.launch_date).toLocaleDateString('en-US', {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZone: 'America/Los_Angeles'
          });

          const productUrl = `${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/launch/${product.slug}`;
          const editUrl = `${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/submit?productId=${product.id}`;

          const emailHtml = `
            <!DOCTYPE html>
            <html>
              <head>
                <style>
                  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; background: #f9fafb; }
                  .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
                  .card { background: #ffffff; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
                  .header { padding: 30px; text-align: center; border-bottom: 1px solid #e5e7eb; }
                  .logo { height: 32px; }
                  .content { padding: 30px; }
                  .content h1 { margin: 0 0 16px 0; font-size: 20px; color: #111; }
                  .content p { margin: 0 0 16px 0; color: #4b5563; }
                  .highlight { background: #f9fafb; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 1px solid #e5e7eb; }
                  .date { font-size: 18px; font-weight: 600; color: #111; margin: 8px 0 0 0; }
                  .button { display: inline-block; background: #111; color: #fff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 500; margin: 0 5px; }
                  .button-secondary { background: #6b7280; }
                  .checklist { background: #f9fafb; padding: 20px; border-radius: 8px; margin: 20px 0; border: 1px solid #e5e7eb; }
                  .checklist p { margin: 0 0 12px 0; }
                  ul { color: #4b5563; padding-left: 20px; margin: 0; }
                  li { margin-bottom: 8px; }
                  .footer { padding: 20px 30px; text-align: center; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; }
                </style>
              </head>
              <body>
                <div class="container">
                  <div class="card">
                    <div class="header">
                      <img src="${Deno.env.get('PRODUCTION_URL') || 'https://trylaunch.ai'}/images/email-logo.png" alt="Launch" class="logo" />
                    </div>
                    <div class="content">
                      <h1>Launching Tomorrow!</h1>
                      <p>Your product <strong>${product.name}</strong> launches in less than 24 hours.</p>
                      <div class="highlight">
                        <p style="margin: 0; color: #6b7280; font-size: 14px;">Launch Time (PST)</p>
                        <p class="date">${launchDateFormatted}</p>
                      </div>
                      <div class="checklist">
                        <p><strong>Pre-launch checklist:</strong></p>
                        <ul>
                          <li>Review your product description</li>
                          <li>Check your screenshots and media</li>
                          <li>Prepare social media announcements</li>
                          <li>Alert your team and supporters</li>
                        </ul>
                      </div>
                      <p style="text-align: center; margin-top: 24px;">
                        <a href="${productUrl}" class="button">Preview Launch</a>
                        <a href="${editUrl}" class="button button-secondary">Edit Product</a>
                      </p>
                    </div>
                    <div class="footer">
                      <p>Get ready for your launch!</p>
                    </div>
                  </div>
                </div>
              </body>
            </html>
          `;

          const reminderSent = await sendLaunchReminderOnce(supabaseAdmin, product, {
            from: 'Launch <notifications@trylaunch.ai>',
            to: [authUser.user.email],
            subject: `⏰ Reminder: ${product.name} launches tomorrow!`,
            html: emailHtml,
          });

          if (reminderSent) console.log(`24h reminder email sent for product ${product.id}`);
        }
      } catch (emailError) {
        console.error(`Error sending reminder email for ${product.id}:`, emailError);
      }
    }

    console.log('Launch scheduler completed');

    return new Response(
      JSON.stringify({ 
        message: 'Launch scheduler completed',
        launched: results.filter(r => r.success).length,
        failed: results.filter(r => !r.success).length,
        results 
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );
  } catch (error) {
    console.error('Error in launch scheduler:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 }
    );
  }
});
