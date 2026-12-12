import { SetMetadata } from "@nestjs/common";
import { IS_PUBLIC_ROUTE } from "../constants/auth.constants";

/**
 * Marks a handler as public. On its own this opens nothing: the guard also
 * requires the exact method and path to be listed in `PUBLIC_ROUTES`.
 */
export const Public = (): MethodDecorator => SetMetadata(IS_PUBLIC_ROUTE, true);
