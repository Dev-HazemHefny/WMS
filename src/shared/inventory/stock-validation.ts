import { z } from "zod";

export const stockId = z.string().min(1).max(160);
export const stockQuantity = z.string().max(40);
export const stockVersion = z.number().int().positive();
export const STOCK_LINE_LIMIT = 1000;
