import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from 'sonner';
import { Calendar, Tags, Mail, Loader2, Megaphone, Trash2 } from 'lucide-react';

import AdminSeoTab from '@/components/AdminSeoTab';
import AdminMarketingTab from '@/components/admin/AdminMarketingTab';
import AdminBlogTab from '@/components/admin/AdminBlogTab';
import AdminCategorySponsorsTab from '@/components/admin/AdminCategorySponsorsTab';
import AdminHomepageSponsorsTab from '@/components/admin/AdminHomepageSponsorsTab';
import AdminCollectionsTab from '@/components/admin/AdminCollectionsTab';
import AdminMcpTab from '@/components/admin/AdminMcpTab';

import { format } from 'date-fns';
import { formatCtr } from '@/lib/adTracking';

const Admin = () => {
  const navigate = useNavigate();
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  
  

  useEffect(() => {
    const checkAdminAccess = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      
      if (!user) {
        navigate('/auth');
        return;
      }

      const { data: roleData } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .eq('role', 'admin')
        .maybeSingle();

      if (!roleData) {
        toast.error('Access denied. Admin privileges required.');
        navigate('/');
        return;
      }

      setIsAdmin(true);
      setLoading(false);
    };

    checkAdminAccess();
  }, [navigate]);

  // Scroll to top when loading completes
  useEffect(() => {
    if (!loading && isAdmin) {
      window.scrollTo(0, 0);
    }
  }, [loading, isAdmin]);

  const { data: stats } = useQuery({
    queryKey: ['admin-stats'],
    queryFn: async () => {
      const sevenDaysAgoISO = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [
        allProductsRes,
        usersRes,
        votesRes,
        ratingsRes,
        sponsoredRes,
        ordersRes,
        commentsRes,
        badgesRes,
        mrrRes,
        newProductsRes,
        newUsersRes,
        newVotesRes,
        newRatingsRes,
        newCommentsRes,
        newBadgesRes,
      ] = await Promise.all([
        supabase.from('products').select('id', { count: 'exact', head: true }),
        supabase.from('users').select('id', { count: 'exact', head: true }),
        supabase.from('votes').select('id', { count: 'exact', head: true }),
        supabase.from('product_ratings').select('id', { count: 'exact', head: true }),
        supabase.from('sponsored_products').select('id, sponsorship_type, start_date'),
        supabase.from('orders').select('plan, created_at').in('plan', ['join', 'skip']),
        supabase.from('comments').select('id', { count: 'exact', head: true }),
        supabase.from('products').select('id', { count: 'exact', head: true }).eq('status', 'launched'),
        supabase.from('products').select('verified_mrr').not('verified_mrr', 'is', null),
        supabase.from('products').select('id', { count: 'exact', head: true }).gte('created_at', sevenDaysAgoISO),
        supabase.from('users').select('id', { count: 'exact', head: true }).gte('created_at', sevenDaysAgoISO),
        supabase.from('votes').select('id', { count: 'exact', head: true }).gte('created_at', sevenDaysAgoISO),
        supabase.from('product_ratings').select('id', { count: 'exact', head: true }).gte('created_at', sevenDaysAgoISO),
        supabase.from('comments').select('id', { count: 'exact', head: true }).gte('created_at', sevenDaysAgoISO),
        supabase.from('products').select('id', { count: 'exact', head: true }).eq('status', 'launched').gte('launch_date', sevenDaysAgoISO),
      ]);

      // Calculate advertising revenue from all sponsorships
      const sponsorships = sponsoredRes.data || [];
      let totalRevenue = 0;
      let newRevenue = 0;
      let newAdvertisers = 0;
      sponsorships.forEach(sp => {
        const price = sp.sponsorship_type === 'website' ? 750
          : sp.sponsorship_type === 'newsletter' ? 500
          : sp.sponsorship_type === 'combined' ? 1000
          : sp.sponsorship_type === 'boost' ? 19 : 0;
        totalRevenue += price;
        if (sp.start_date && sp.start_date >= sevenDaysAgoISO) {
          newRevenue += price;
          newAdvertisers += 1;
        }
      });

      // Add launch revenues (join = $9, skip = $39)
      const orders = ordersRes.data || [];
      orders.forEach(order => {
        const price = order.plan === 'join' ? 9 : order.plan === 'skip' ? 39 : 0;
        totalRevenue += price;
        if (order.created_at && order.created_at >= sevenDaysAgoISO) {
          newRevenue += price;
          newAdvertisers += 1;
        }
      });

      // Calculate total verified MRR (stored in cents, convert to dollars)
      const mrrProducts = mrrRes.data || [];
      const totalVerifiedMRR = mrrProducts.reduce((sum, p) => sum + (p.verified_mrr || 0), 0) / 100;

      return {
        totalProducts: allProductsRes.count || 0,
        totalUsers: usersRes.count || 0,
        totalVotes: votesRes.count || 0,
        totalRatings: ratingsRes.count || 0,
        totalSponsorships: sponsorships.length,
        totalPromotions: orders.length,
        totalRevenue,
        totalComments: commentsRes.count || 0,
        totalBadges: badgesRes.count || 0,
        totalVerifiedMRR,
        newProducts: newProductsRes.count || 0,
        newUsers: newUsersRes.count || 0,
        newVotes: newVotesRes.count || 0,
        newRatings: newRatingsRes.count || 0,
        newComments: newCommentsRes.count || 0,
        newBadges: newBadgesRes.count || 0,
        newAdvertisers,
        newRevenue,
      };
    },
    enabled: isAdmin,
  });


  const [userSearch, setUserSearch] = useState('');
  const [userToDelete, setUserToDelete] = useState<{ id: string; username: string } | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  const { data: allUsers, refetch: refetchUsers } = useQuery({
    queryKey: ['all-users', userSearch],
    queryFn: async () => {
      let query = supabase
        .from('users')
        .select('id, username, avatar_url, created_at')
        .order('created_at', { ascending: false })
        .limit(50);

      if (userSearch.trim()) {
        query = query.ilike('username', `%${userSearch.trim()}%`);
      }

      const { data: usersData, error: usersError } = await query;

      if (usersError) throw usersError;

      // Fetch roles separately for each user
      const usersWithRoles = await Promise.all(
        (usersData || []).map(async (user) => {
          const { data: rolesData } = await supabase
            .from('user_roles')
            .select('role')
            .eq('user_id', user.id);
          
          return {
            ...user,
            user_roles: rolesData || [],
          };
        })
      );

      return usersWithRoles;
    },
    enabled: isAdmin,
  });

  const filteredUsers = allUsers;

  const [productSearch, setProductSearch] = useState('');
  const [productToDelete, setProductToDelete] = useState<{ id: string; name: string; slug: string } | null>(null);
  const [deletingProduct, setDeletingProduct] = useState(false);

  const { data: searchedProducts, refetch: refetchSearchedProducts } = useQuery({
    queryKey: ['admin-product-search', productSearch],
    queryFn: async () => {
      const term = productSearch.trim();
      if (!term) return [];
      const { data, error } = await supabase
        .from('products')
        .select('id, name, slug, status, launch_date')
        .or(`slug.ilike.%${term}%,name.ilike.%${term}%`)
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return data || [];
    },
    enabled: isAdmin && productSearch.trim().length > 0,
  });


  const { data: sponsoredProducts, refetch: refetchSponsored } = useQuery({
    queryKey: ['sponsored-products-admin'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sponsored_products')
        .select(`
          *,
          products(id, name, slug, tagline)
        `)
        .order('start_date', { ascending: true });

      if (error) throw error;
      return data;
    },
    enabled: isAdmin,
  });

  const { data: promotionOrders } = useQuery({
    queryKey: ['promotion-orders-admin'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('orders')
        .select(`
          *,
          products(id, name, slug, tagline, launch_date),
          users!orders_user_id_fkey(username, name, avatar_url)
        `)
        .in('plan', ['join', 'skip']) // join = Launch Lite, skip = Launch
        .order('created_at', { ascending: false });

      if (error) throw error;
      return data;
    },
    enabled: isAdmin,
  });

  // Fetch product icons for display
  const { data: adminIconMap } = useQuery({
    queryKey: ['admin-product-icons-dashboard'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('product_media')
        .select('product_id, url')
        .eq('type', 'icon')
        .not('url', 'is', null);
      if (error) throw error;
      const map = new Map<string, string>();
      (data || []).forEach((item: any) => {
        if (!map.has(item.product_id)) map.set(item.product_id, item.url);
      });
      return map;
    },
    staleTime: 1000 * 60 * 10,
    enabled: isAdmin,
  });


  const deleteSponsorship = async (sponsorshipId: string) => {
    const { error } = await supabase
      .from('sponsored_products')
      .delete()
      .eq('id', sponsorshipId);

    if (error) {
      toast.error('Failed to delete sponsorship');
      return;
    }

    toast.success('Sponsorship deleted');
    refetchSponsored();
  };


  const getSponsorshipTypeLabel = (type: string) => {
    switch (type) {
      case 'website': return 'Website';
      case 'newsletter': return 'Newsletter';
      case 'combined': return 'Combined';
      default: return type;
    }
  };

  const getSponsorshipPrice = (type: string) => {
    switch (type) {
      case 'website': return 750;
      case 'newsletter': return 500;
      case 'combined': return 1000;
      case 'boost': return 19;
      default: return 0;
    }
  };

  const isSponsorshipActive = (startDate: string, endDate: string) => {
    const now = new Date();
    const start = new Date(startDate);
    const end = new Date(endDate);
    return now >= start && now <= end;
  };

  const isSponsorshipUpcoming = (startDate: string) => {
    const now = new Date();
    const start = new Date(startDate);
    return now < start;
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!isAdmin) {
    return null;
  }

  return (
    <div className="min-h-screen">
      <Tabs defaultValue="metrics" className="w-full">
        <div className="container mx-auto px-4 py-4 md:py-6">
          <div className="flex flex-col items-center gap-4 md:flex-row md:justify-between">
            <div className="hidden md:block md:flex-1" />
            <h1 className="text-4xl font-bold">Admin</h1>
            <div className="flex w-full justify-center overflow-x-auto md:w-auto md:flex-1 md:justify-end">
              <TabsList>
                <TabsTrigger value="metrics">Metrics</TabsTrigger>
                <TabsTrigger value="mcp">MCP</TabsTrigger>
                <TabsTrigger value="manage">Ops</TabsTrigger>
                <TabsTrigger value="marketing">Marketing</TabsTrigger>
                <TabsTrigger value="outreach" onClick={() => navigate('/admin/outreach')}>Outreach</TabsTrigger>
              </TabsList>
            </div>
          </div>
        </div>

        <TabsContent value="mcp" className="mt-0"><AdminMcpTab /></TabsContent>

        <TabsContent value="metrics" className="mt-0">
          <div className="container mx-auto px-4 py-8 md:py-10">
            <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 md:gap-6">
              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Products</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">⚡ {stats?.totalProducts || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newProducts || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Vibe Coders</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">🎉 {stats?.totalUsers || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newUsers || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Votes</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">⬆ {stats?.totalVotes || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newVotes || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Ratings</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">⭐ {stats?.totalRatings || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newRatings || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Comments</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">💬 {stats?.totalComments || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newComments || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Advertisers</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">🎯 {(stats?.totalPromotions || 0) + (stats?.totalSponsorships || 0)}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newAdvertisers || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Badges Awarded</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">🏅 {stats?.totalBadges || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+{stats?.newBadges || 0} past 7 days</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Verified MRR</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">💵 ${stats?.totalVerifiedMRR?.toLocaleString() || 0}</div>
                  <div className="mt-5 text-sm font-medium text-muted-foreground">across launches</div>
                </CardContent>
              </Card>

              <Card className="relative flex min-h-[248px] flex-col overflow-hidden rounded-xl md:min-h-[310px]">
                <img src="/images/launch-logo.png" alt="" className="absolute right-6 top-6 h-7 md:right-9 md:top-9" />
                <CardHeader className="p-6 pb-0 md:p-9 md:pb-0">
                  <CardTitle className="text-base font-medium text-muted-foreground">Revenue</CardTitle>
                </CardHeader>
                <CardContent className="mt-auto p-6 pt-0 md:p-9 md:pt-0">
                  <div className="text-5xl font-bold leading-none tracking-tight md:text-6xl">💰 ${stats?.totalRevenue?.toLocaleString() || 0}</div>
                  <div className="mt-5 text-sm font-medium text-emerald-600 dark:text-emerald-400">+${(stats?.newRevenue || 0).toLocaleString()} past 7 days</div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="manage" className="mt-0">
          <div className="container mx-auto px-4 py-8">
            <Tabs defaultValue="users" className="space-y-4">
              <TabsList className="h-9 bg-transparent border rounded-md p-1 gap-1">
                <TabsTrigger value="users" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">Members</TabsTrigger>
                <TabsTrigger value="promotion" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">Launches</TabsTrigger>
                <TabsTrigger value="advertising" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">Advertising</TabsTrigger>
                <TabsTrigger value="blog" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">Blog</TabsTrigger>
                <TabsTrigger value="seo" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">SEO</TabsTrigger>
                <TabsTrigger value="collections" className="text-xs px-3 h-7 rounded-md data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors">Collections</TabsTrigger>
              </TabsList>

              <TabsContent value="users" className="space-y-4">
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle>Members</CardTitle>
                        <CardDescription>Manage member accounts and roles</CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4">
                      <Input
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search by username…"
                        className="max-w-xs"
                      />
                    </div>
                    <div className="space-y-4">
                      {filteredUsers?.map((user) => (
                        <div key={user.id} className="border rounded-lg p-4 flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <img 
                              src={user.avatar_url || `https://api.dicebear.com/7.x/avataaars/svg?seed=${user.username}`}
                              alt={user.username}
                              className="h-10 w-10 rounded-full"
                            />
                            <div>
                              <p className="font-medium">{user.username}</p>
                              <p className="text-sm text-muted-foreground">
                                Joined {new Date(user.created_at!).toLocaleDateString()}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {user.user_roles?.map((ur: any) => (
                              <Badge key={ur.role} variant="secondary">
                                {ur.role}
                              </Badge>
                            ))}
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setUserToDelete({ id: user.id, username: user.username || '' })}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                      {filteredUsers?.length === 0 && (
                        <p className="text-sm text-muted-foreground">No members match that search.</p>
                      )}
                    </div>
                  </CardContent>
                </Card>

                <AlertDialog open={!!userToDelete} onOpenChange={(open) => !open && setUserToDelete(null)}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete @{userToDelete?.username}?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This permanently deletes the account and all of their products, votes, comments,
                        collections and orders. This cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={deletingUser}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        disabled={deletingUser}
                        onClick={async (e) => {
                          e.preventDefault();
                          if (!userToDelete) return;
                          setDeletingUser(true);
                          try {
                            const { data, error } = await supabase.functions.invoke('admin-delete-user', {
                              body: { userId: userToDelete.id },
                            });
                            if (error) throw error;
                            if (data?.error) throw new Error(data.error);
                            toast.success(`Deleted @${userToDelete.username}`);
                            setUserToDelete(null);
                            refetchUsers();
                          } catch (err: any) {
                            toast.error(err?.message || 'Failed to delete account');
                          } finally {
                            setDeletingUser(false);
                          }
                        }}
                      >
                        {deletingUser ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Delete account'}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </TabsContent>


              <TabsContent value="promotion" className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle>Delete a Launch</CardTitle>
                    <CardDescription>Search for a product by name or slug and permanently delete it</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4">
                      <Input
                        value={productSearch}
                        onChange={(e) => setProductSearch(e.target.value)}
                        placeholder="Search by product name or slug…"
                        className="max-w-xs"
                      />
                    </div>
                    <div className="space-y-3">
                      {searchedProducts?.map((product) => (
                        <div key={product.id} className="border rounded-lg p-4 flex items-center justify-between">
                          <div>
                            <p className="font-medium">{product.name}</p>
                            <p className="text-sm text-muted-foreground">
                              /{product.slug} · {product.status}
                              {product.launch_date && ` · ${format(new Date(product.launch_date), 'MMM d, yyyy')}`}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => navigate(`/launch/${product.slug}`)}
                            >
                              View
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setProductToDelete({ id: product.id, name: product.name, slug: product.slug })}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                      {productSearch.trim() && searchedProducts?.length === 0 && (
                        <p className="text-sm text-muted-foreground">No products match that search.</p>
                      )}
                    </div>
                  </CardContent>
                </Card>

                <AlertDialog open={!!productToDelete} onOpenChange={(open) => !open && setProductToDelete(null)}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete {productToDelete?.name}?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This permanently deletes /{productToDelete?.slug} and all of its votes, comments,
                        media, orders and analytics. This cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={deletingProduct}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        disabled={deletingProduct}
                        onClick={async (e) => {
                          e.preventDefault();
                          if (!productToDelete) return;
                          setDeletingProduct(true);
                          try {
                            const { data, error } = await supabase.functions.invoke('admin-delete-product', {
                              body: { productId: productToDelete.id },
                            });
                            if (error) throw error;
                            if (data?.error) throw new Error(data.error);
                            toast.success(`Deleted ${productToDelete.name}`);
                            setProductToDelete(null);
                            refetchSearchedProducts();
                          } catch (err: any) {
                            toast.error(err?.message || 'Failed to delete launch');
                          } finally {
                            setDeletingProduct(false);
                          }
                        }}
                      >
                        {deletingProduct ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Delete launch'}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>

                <Card>
                  <CardHeader>
                    <CardTitle>Launches</CardTitle>
                    <CardDescription>Products with Launch Lite or Launch plans that need promotion on socials and newsletter</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      {promotionOrders?.map((order) => {
                        const planLabel = order.plan === 'join' ? 'Launch Lite' : 'Launch';
                        const planPrice = order.plan === 'join' ? '$9' : '$39';
                        
                        return (
                          <div key={order.id} className="border rounded-lg p-4 space-y-3">
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-1">
                                  {order.products?.id && adminIconMap?.get(order.products.id) && (
                                    <img src={adminIconMap.get(order.products.id)} alt="" className="w-6 h-6 rounded-md object-cover flex-shrink-0" />
                                  )}
                                  <h3 className="font-semibold text-lg">{order.products?.name || 'Unknown Product'}</h3>
                                  <Badge variant={order.plan === 'skip' ? 'default' : 'secondary'}>
                                    {planLabel}
                                  </Badge>
                                </div>
                                <p className="text-sm text-muted-foreground">{order.products?.tagline}</p>
                                <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
                                  <span>By: {order.users?.name || order.users?.username}</span>
                                  {order.products?.launch_date && (
                                    <span className="flex items-center gap-1">
                                      <Calendar className="h-3 w-3" />
                                      Launch: {format(new Date(order.products.launch_date), 'MMM d, yyyy')}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="text-right">
                                <p className="text-lg font-bold text-primary">{planPrice}</p>
                                <p className="text-xs text-muted-foreground">
                                  Ordered {format(new Date(order.created_at!), 'MMM d, yyyy')}
                                </p>
                              </div>
                            </div>
                            
                            <div className="flex gap-2">
                              <Button 
                                size="sm" 
                                variant="outline"
                                onClick={() => navigate(`/launch/${order.products?.slug}`)}
                              >
                                View Product
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                      
                      {(!promotionOrders || promotionOrders.length === 0) && (
                        <p className="text-center text-muted-foreground py-8">
                          No paid launch plans yet
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="advertising" className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle>Sponsored Products</CardTitle>
                    <CardDescription>View and manage all sponsorship bookings</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      {sponsoredProducts?.map((sp: any) => {
                        const isActive = isSponsorshipActive(sp.start_date, sp.end_date);
                        const isUpcoming = isSponsorshipUpcoming(sp.start_date);
                        const isCustom = sp.ad_type === 'custom';

                        return (
                          <div key={sp.id} className="border rounded-lg p-4 space-y-3">
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-1">
                                  {isCustom && sp.custom_image_url ? (
                                    <img src={sp.custom_image_url} alt="" className="w-6 h-6 rounded-md object-cover flex-shrink-0" />
                                  ) : sp.products?.id && adminIconMap?.get(sp.products.id) ? (
                                    <img src={adminIconMap.get(sp.products.id)} alt="" className="w-6 h-6 rounded-md object-cover flex-shrink-0" />
                                  ) : null}
                                  <h3 className="font-semibold text-lg">
                                    {isCustom ? (sp.custom_title || 'Custom Ad') : (sp.products?.name || 'Unknown Product')}
                                  </h3>
                                  <Badge variant={isCustom ? 'default' : 'secondary'}>
                                    {isCustom ? 'Custom Ad' : 'Product Ad'}
                                  </Badge>
                                  {isActive && <Badge className="bg-green-600">Active</Badge>}
                                  {isUpcoming && <Badge variant="secondary">Upcoming</Badge>}
                                  {!isActive && !isUpcoming && <Badge variant="outline">Expired</Badge>}
                                </div>
                                <p className="text-sm text-muted-foreground">
                                  {isCustom ? (sp.custom_description || '') : sp.products?.tagline}
                                </p>
                                {isCustom && sp.custom_target_url && (
                                  <p className="text-xs text-muted-foreground mt-1 break-all">
                                    → <a href={sp.custom_target_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{sp.custom_target_url}</a>
                                  </p>
                                )}
                              </div>
                              <div className="text-right">
                                <Badge variant="outline">{getSponsorshipTypeLabel(sp.sponsorship_type)}</Badge>
                                <p className="text-lg font-bold text-primary mt-1">
                                  ${getSponsorshipPrice(sp.sponsorship_type)}
                                </p>
                              </div>
                            </div>

                            {isCustom && sp.custom_image_url && (
                              <img src={sp.custom_image_url} alt="" className="w-full max-h-40 object-cover rounded-md border" />
                            )}

                            <div className="flex items-center gap-4 text-sm text-muted-foreground">
                              <div className="flex items-center gap-1">
                                <Calendar className="h-4 w-4" />
                                <span>{format(new Date(sp.start_date), 'MMM d, yyyy')} - {format(new Date(sp.end_date), 'MMM d, yyyy')}</span>
                              </div>
                              <span>Position: #{sp.position}</span>
                            </div>

                            <div className="flex items-center gap-6 text-sm">
                              <div>
                                <span className="text-muted-foreground">Impressions </span>
                                <strong>{(sp.impressions || 0).toLocaleString()}</strong>
                              </div>
                              <div>
                                <span className="text-muted-foreground">Clicks </span>
                                <strong>{(sp.clicks || 0).toLocaleString()}</strong>
                              </div>
                              <div>
                                <span className="text-muted-foreground">CTR </span>
                                <strong>{formatCtr(sp.clicks, sp.impressions)}</strong>
                              </div>
                            </div>

                            <div className="flex gap-2">
                              {!isCustom && sp.products?.slug && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => navigate(`/launch/${sp.products?.slug}`)}
                                >
                                  View Product
                                </Button>
                              )}
                              {isCustom && sp.custom_target_url && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => window.open(sp.custom_target_url, '_blank', 'noopener,noreferrer')}
                                >
                                  Open Destination
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => deleteSponsorship(sp.id)}
                              >
                                Delete
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                      
                      {sponsoredProducts?.length === 0 && (
                        <p className="text-center text-muted-foreground py-8">
                          No sponsorships found
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>

                <AdminHomepageSponsorsTab />
                <AdminCategorySponsorsTab />
              </TabsContent>


              <TabsContent value="blog" className="space-y-4">
                <AdminBlogTab />
              </TabsContent>

              <TabsContent value="seo" className="space-y-4">
                <AdminSeoTab />
              </TabsContent>

              <TabsContent value="collections" className="space-y-4">
                <AdminCollectionsTab />
              </TabsContent>
            </Tabs>
          </div>
        </TabsContent>

        <TabsContent value="marketing" className="mt-0">
          <div className="container mx-auto px-4 py-8">
            <AdminMarketingTab />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Admin;
