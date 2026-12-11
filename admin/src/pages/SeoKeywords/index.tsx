/**
 * SEO keywords: the keyword list the blog writers work from (public.seo_keywords) and the search
 * trends collected for ideas (public.seo_trend_runs / seo_trend_items).
 */
import { DashboardLayout } from '@/components/layout';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KeywordsTab } from './KeywordsTab';
import { TrendsTab } from './TrendsTab';

export function SeoKeywords() {
  return (
    <DashboardLayout title="SEO keywords">
      <div className="space-y-4 pb-16">
        <Tabs defaultValue="keywords">
          <TabsList>
            <TabsTrigger value="keywords">Keywords</TabsTrigger>
            <TabsTrigger value="trends">Trends</TabsTrigger>
          </TabsList>
          <TabsContent value="keywords" className="mt-4">
            <KeywordsTab />
          </TabsContent>
          <TabsContent value="trends" className="mt-4">
            <TrendsTab />
          </TabsContent>
        </Tabs>
      </div>
    </DashboardLayout>
  );
}
