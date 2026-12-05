import type { Metadata } from "next";
import { Pixelify_Sans, VT323 } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";

const pixelify = Pixelify_Sans({
  variable: "--font-pixelify",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const vt323 = VT323({
  variable: "--font-vt323",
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
    <html lang="en" className={`${pixelify.variable} ${vt323.variable} h-full`}>
      <body className="flex min-h-full flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
