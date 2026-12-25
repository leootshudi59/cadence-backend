import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Put,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { ZodResponse } from "nestjs-zod";
import type { RequestAuth } from "../auth/types";
import { ApiProtectedOperation } from "../decorators/api-operation.decorator";
import { CurrentAuth } from "../decorators/current-auth.decorator";
import {
  GetProfileResponseDto,
  PutHandleDto,
  PutProfileDto,
  PutProfileResponseDto,
  type ProfileResponse,
} from "../dtos/profile";
import { profileResponse } from "../mappers/api-response.mapper";
import { ProfileService } from "../services/profile.service";

@ApiTags("profiles")
@Controller("profile")
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get()
  @ApiProtectedOperation({
    operationId: "getProfile",
    summary: "Get the authenticated account profile",
  })
  @ZodResponse({ type: GetProfileResponseDto, status: HttpStatus.OK })
  async get(@CurrentAuth() auth: RequestAuth): Promise<ProfileResponse> {
    return profileResponse(await this.profileService.findCurrent(auth));
  }

  @Put()
  @ApiProtectedOperation({
    operationId: "putProfile",
    summary: "Create or replace the authenticated account profile",
  })
  @ZodResponse({ type: PutProfileResponseDto, status: HttpStatus.OK })
  async put(
    @CurrentAuth() auth: RequestAuth,
    @Body() input: PutProfileDto,
  ): Promise<ProfileResponse> {
    return profileResponse(await this.profileService.putCurrent(auth, input));
  }

  /**
   * A dedicated route, not a field of the full replace above: `PUT /profile`
   * resets what it omits, so a handle there would mean "clear" or "keep" by
   * accident. It shares the per-account request budget of the handle lookup,
   * because `HANDLE_TAKEN` also tells whether a handle exists.
   */
  @Put("handle")
  @UseGuards(ThrottlerGuard)
  @ApiProtectedOperation(
    {
      operationId: "putProfileHandle",
      summary: "Set or change the authenticated account's handle",
    },
    { rateLimited: true },
  )
  @ZodResponse({ type: PutProfileResponseDto, status: HttpStatus.OK })
  async putHandle(
    @CurrentAuth() auth: RequestAuth,
    @Body() input: PutHandleDto,
  ): Promise<ProfileResponse> {
    return profileResponse(
      await this.profileService.setHandle(auth, input.handle),
    );
  }
}
