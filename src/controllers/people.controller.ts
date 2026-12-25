import {
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
  UseGuards,
} from "@nestjs/common";
import { ApiParam, ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { ZodResponse } from "nestjs-zod";
import type { RequestAuth } from "../auth/types";
import { ApiProtectedOperation } from "../decorators/api-operation.decorator";
import { CurrentAuth } from "../decorators/current-auth.decorator";
import {
  PersonByHandleResponseDto,
  type PersonByHandleResponse,
} from "../dtos/people";
import { personByHandleResponse } from "../mappers/api-response.mapper";
import { PeopleService } from "../services/people.service";

/**
 * People are found ONLY by an exact handle. There is deliberately no list, no
 * search and no prefix match anywhere in this API. Every call counts against the
 * signed-in account's request budget (30 a minute, shared with setting a handle).
 */
@ApiTags("people")
@UseGuards(ThrottlerGuard)
@Controller("people")
export class PeopleController {
  constructor(private readonly peopleService: PeopleService) {}

  @Get("by-handle/:handle")
  // The answer is about someone else's account: never kept by a cache.
  @Header("Cache-Control", "no-store")
  @ApiProtectedOperation(
    {
      operationId: "getPersonByHandle",
      summary: "Find a person by their exact handle",
    },
    { rateLimited: true },
  )
  @ApiParam({
    name: "handle",
    type: String,
    description:
      "The handle, matched exactly after normalizing it (trimmed, a leading @ removed, lowercased). A malformed, reserved or unknown handle is the same 404 `HANDLE_NOT_FOUND`.",
  })
  @ZodResponse({ type: PersonByHandleResponseDto, status: HttpStatus.OK })
  async getByHandle(
    @CurrentAuth() auth: RequestAuth,
    @Param("handle") handle: string,
  ): Promise<PersonByHandleResponse> {
    return personByHandleResponse(
      await this.peopleService.findByHandle(auth, handle),
    );
  }
}
