import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: "/en-US", destination: "/", permanent: true },
      { source: "/en-US/:path*", destination: "/:path*", permanent: true },
      { source: "/vi-VN", destination: "/vi", permanent: true },
      { source: "/vi-VN/:path*", destination: "/vi/:path*", permanent: true },
      // URLs of the previous site.
      {
        source: "/wholesale-shop",
        destination: "/wholesale/landing-shop",
        permanent: true,
      },
      { source: "/portals", destination: "/member", permanent: true },
      { source: "/portals/:path*", destination: "/member", permanent: true },
      { source: "/user-portal", destination: "/member", permanent: true },
      { source: "/user-dashboard", destination: "/member", permanent: true },
      {
        source: "/wholesale-member-portal",
        destination: "/member",
        permanent: true,
      },
      {
        source: "/wholesale-member-dashboard",
        destination: "/member",
        permanent: true,
      },
      {
        source: "/order-feedback",
        destination: "/order-tracking",
        permanent: true,
      },
    ];
  },
  images: {
    formats: ["image/avif", "image/webp"],
    // `quality` props outside this list are rejected in Next 16.
    qualities: [75, 90],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "d2xsxph8kpxj0f.cloudfront.net",
      },
      {
        protocol: "https",
        hostname: "**.storage.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
      {
        protocol: "https",
        hostname: "**.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
      {
        protocol: "https",
        hostname: "saigonexpresstasmania.com",
        pathname: "/manus-storage/**",
      },
      {
        protocol: "https",
        hostname: "saigonexpress.com.au",
        pathname: "/manus-storage/**",
      },
      {
        protocol: "https",
        hostname: "cdn.saigonexpress.com.au",
      },
      {
        // Same R2 bucket under the older domain; admin uploads can still use it.
        protocol: "https",
        hostname: "cdn.saigonexpresstasmania.com.au",
      },
      {
        // Blog cover photos from Unsplash (scripts/generate-blog-post.mjs). Their API terms require
        // linking to Unsplash's own image URLs instead of copying the files.
        protocol: "https",
        hostname: "images.unsplash.com",
      },
    ],
  },
  webpack: (config, { dev }) => {
    if (dev) {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: [
          "**/node_modules/**",
          "**/admin/**",
          "**/scripts/**",
          "**/supabase/**",
          "**/refs/**",
          "**/fbposter/**",
        ],
      };
    }
    return config;
  },
};

export default withNextIntl(nextConfig);
