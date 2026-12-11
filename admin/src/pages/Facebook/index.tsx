import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DashboardLayout } from '@/components/layout';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useUserProfile } from '@/hooks/useUserProfile';
import { getPageStatus, type PageStatus } from '@/lib/facebook/page-api';
import { DraftsTab } from './DraftsTab';
import { PagePostsTab } from './PagePostsTab';
import { SeedsTab } from './SeedsTab';
import { SourcesTab } from './SourcesTab';

/** Facebook posts: drafts from the assistant and fbposter, publishing, and what the posts are made from. */
export function FacebookPosts() {
  const { profile, isLoading } = useUserProfile();
  const isAdmin = profile?.user_role === 'admin';
  const [page, setPage] = useState<PageStatus | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    getPageStatus()
      .then(setPage)
      .catch((err: unknown) => setPageError(err instanceof Error ? err.message : String(err)));
  }, [isAdmin]);

  if (isLoading) {
    return (
      <DashboardLayout title="Facebook posts">
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      </DashboardLayout>
    );
  }

  if (!isAdmin) {
    return (
      <DashboardLayout title="Facebook posts">
        <Card>
          <CardHeader>
            <CardTitle>Admin access required</CardTitle>
            <CardDescription>Only administrators can manage Facebook posts.</CardDescription>
          </CardHeader>
        </Card>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title="Facebook posts">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Facebook posts</CardTitle>
            <CardDescription>
              Drafts written by the AI assistant (Facebook posts) and by fbposter wait here. Nothing goes to Facebook until you click
              Publish or Schedule.{' '}
              {page?.connected ? (
                <>
                  Page: <span className="font-medium text-foreground">{page.page?.name}</span>.
                </>
              ) : pageError ? (
                <span className="text-destructive">Could not check the Page: {pageError}</span>
              ) : page ? (
                <>
                  The Page is not connected yet: <Link to="/settings" className="underline">connect it in Settings</Link>.
                </>
              ) : null}
            </CardDescription>
          </CardHeader>
        </Card>

        <Tabs defaultValue="drafts">
          <TabsList>
            <TabsTrigger value="drafts">Drafts</TabsTrigger>
            <TabsTrigger value="page">On the Page</TabsTrigger>
            <TabsTrigger value="sources">Sources</TabsTrigger>
            <TabsTrigger value="seeds">Update seeds</TabsTrigger>
          </TabsList>
          <TabsContent value="drafts" className="mt-4">
            <DraftsTab page={page} />
          </TabsContent>
          <TabsContent value="page" className="mt-4">
            <PagePostsTab page={page} />
          </TabsContent>
          <TabsContent value="sources" className="mt-4">
            <SourcesTab />
          </TabsContent>
          <TabsContent value="seeds" className="mt-4">
            <SeedsTab page={page} />
          </TabsContent>
        </Tabs>
      </div>
    </DashboardLayout>
  );
}
