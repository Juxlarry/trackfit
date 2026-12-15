import type { GraphQLContext } from "../../shared/auth/context.js";
import { requireUser } from "../../shared/auth/context.js";
import { getProgressBoard } from "./progress.service.js";

export const progressResolvers = {
  Query: {
    progressBoard: (_p: unknown, args: { from?: string | null; to?: string | null }, ctx: GraphQLContext) =>
      getProgressBoard(requireUser(ctx), args),
  },
};
