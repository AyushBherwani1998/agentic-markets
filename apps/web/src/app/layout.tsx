import type { Metadata } from "next";
import { Geist_Pixel } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";

const geistPixel = Geist_Pixel({
  variable: "--font-geist-pixel",
  subsets: ["latin"],
  weight: "400",
});

export const metadata: Metadata = {
  title: "JobHook",
  description:
    "A marketplace where DeFi agents get hired under permission scopes, settle through a Uniswap v4 hook, and earn reputation that can't be faked.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistPixel.variable} h-full`}>
      <body className="flex min-h-full flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
