import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { ProjectsService } from 'src/projects/projects.service';
import { toPaginatedDto } from 'src/_utils/pagination/pagination.mapper';
import { PaginationDto } from 'src/_utils/pagination/responses/pagination.dto';
import { UserRoleEnum } from 'src/logto/_utils/enums/permissions.enum';
import { LogtoInvitation } from 'src/logto/_utils/types/responses/invitation.types';
import {
  LogtoOrganization,
  LogtoUser,
} from 'src/logto/_utils/types/responses/responses.type';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { LogtoRequests } from 'src/logto/logto.requests';
import { StorageMapper } from 'src/storage/storage.mapper';
import { UsersPaginatedQueryDto } from 'src/users/_utils/dto/query/user-paginated-query.dto';
import { GetUserLightDto } from 'src/users/_utils/dto/responses/get-user-light.dto';
import { UsersMapper } from 'src/users/user.mapper';
import { CreateInvitationDto } from './_utils/dto/requests/create-invitation.dto';
import { CreateOrganizationDto } from './_utils/dto/requests/create-organization.dto';
import { UpdateInvitationStatusDto } from './_utils/dto/requests/update-invitation-status.dto';
import { UploadedImage } from 'src/storage/image-upload';
import { UpdateOrganizationDto } from './_utils/dto/requests/update-organization.dto';
import { GetInvitationDto } from './_utils/dto/responses/get-invitation.dto';
import { GetOrganizationDetailsDto } from './_utils/dto/responses/get-organization-details.dto';
import { GetOrganizationLightDto } from './_utils/dto/responses/get-organization-light.dto';
import { InvitationStatusEnum } from './_utils/enums/invitations-status.enum';
import { UpdateInvitationStatusEnum } from './_utils/enums/update-invitations-status.enum';
import { OrganizationDomain } from './organization.domain';
import { OrganizationsMapper } from './organization.mapper';
import { FileUploadService } from 'src/storage/file-upload.service';
import { OrganizationsExceptions } from './_utils/errors/organizations-exceptions';
import {
  LogtoRolesEnum,
  RoleTypeEnum,
} from 'src/logto/_utils/types/roles.type';
import { StorageService } from 'src/storage/storage.service';

const MAX_OWNED_ORGANIZATIONS = 5;
const MAX_INVITATIONS_PER_DAY = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly organizationsMapper: OrganizationsMapper,
    private readonly logtoRequests: LogtoRequests,
    private readonly usersMapper: UsersMapper,
    private readonly fileUploadService: FileUploadService,
    private readonly storageMapper: StorageMapper,
    private readonly storageService: StorageService,
    private readonly exceptions: OrganizationsExceptions,
    @Inject(forwardRef(() => ProjectsService))
    private readonly projectsService: ProjectsService,
  ) {}

  async createOrganization(
    createOrganizationDto: CreateOrganizationDto,
    logoFile: UploadedImage | undefined,
    user: LogtoUser,
  ): Promise<GetOrganizationLightDto> {
    const owned = (
      await this.logtoRequests.getUserOrganizations(user.id)
    )?.filter(({ customData }) => customData?.ownerId === user.id);
    if ((owned?.length ?? 0) >= MAX_OWNED_ORGANIZATIONS) {
      throw this.exceptions.TOO_MANY_ORGANIZATIONS;
    }

    const organization = await this.logtoRequests.createOrganization({
      name: createOrganizationDto.name,
      description: createOrganizationDto.description,
      customData: this.organizationsMapper.toOrganizationCustomDataType(
        user.id,
      ),
    });

    const logo = logoFile
      ? this.storageMapper.createOrganizationLogoLocation(
          organization.id,
          logoFile.extension,
        )
      : undefined;
    const fileMapping =
      logo && logoFile
        ? [
            {
              file: logoFile,
              key: logo.key,
            },
          ]
        : [];

    return this.fileUploadService.uploadFilesWithCleanup(
      fileMapping,
      async () => {
        const updatedOrganization = await this.logtoRequests.updateOrganization(
          organization.id,
          {
            customData: {
              ...organization.customData,
              ...(logo && { logoUrl: logo.url }),
            },
          },
        );

        await this.logtoRequests.addUsersToOrganization(
          updatedOrganization.id,
          [user.id],
        );

        const adminRoleId = await this.getAdminOrganizationRoleIds();
        await this.logtoRequests.assignRolesToOrganizationMembers(
          updatedOrganization.id,
          [user.id],
          [adminRoleId],
        );

        return this.organizationsMapper.toOrganizationLightDto(
          updatedOrganization,
        );
      },
    );
  }

  async getOrganizationRoles(): Promise<{ id: string; name: string }[]> {
    const roles = await this.logtoRequests.getOrganizationsRoles();
    return (roles ?? [])
      .filter((r) => r.type === RoleTypeEnum.USER)
      .map((r) => ({ id: r.id, name: r.name }));
  }

  private async getAdminOrganizationRoleIds(): Promise<string> {
    const roles = await this.logtoRequests.getOrganizationsRoles();
    const adminRole = roles?.find(
      (r) => r.name === LogtoRolesEnum.ADMIN && r.type === RoleTypeEnum.USER,
    );
    if (!adminRole) {
      throw this.exceptions.ADMIN_ORGANIZATION_ROLE_NOT_FOUND();
    }
    return adminRole.id;
  }

  async updateOrganization(
    user: LogtoUserWithOrganizations,
    updateOrganizationDto: UpdateOrganizationDto,
  ): Promise<GetOrganizationLightDto> {
    const updatedOrganization = await this.logtoRequests.updateOrganization(
      user.currentOrganization.id,
      {
        name: updateOrganizationDto.name,
        description: updateOrganizationDto.description,
      },
    );

    return this.organizationsMapper.toOrganizationLightDto(updatedOrganization);
  }

  async uploadOrganizationLogo(
    user: LogtoUserWithOrganizations,
    logoFile: UploadedImage,
  ): Promise<GetOrganizationLightDto> {
    const orgId = user.currentOrganization.id;
    const logo = this.storageMapper.createOrganizationLogoLocation(
      orgId,
      logoFile.extension,
    );
    const previousLogoUrl = user.currentOrganization.customData.logoUrl;
    const previousKey = previousLogoUrl
      ? this.storageMapper.toObjectKeyFromPublicUrl(previousLogoUrl)
      : null;
    const updatedOrganization =
      await this.fileUploadService.uploadFilesWithCleanup(
        [
          {
            file: logoFile,
            key: logo.key,
          },
        ],
        async () => {
          const updatedOrganization =
            await this.logtoRequests.updateOrganization(orgId, {
              customData: {
                ...user.currentOrganization.customData,
                logoUrl: logo.url,
              },
            });
          return this.organizationsMapper.toOrganizationLightDto(
            updatedOrganization,
          );
        },
      );

    if (previousKey && previousKey !== logo.key) {
      await this.storageService.deleteFiles([previousKey]);
    }
    return updatedOrganization;
  }

  async deleteOrganizationLogo(
    user: LogtoUserWithOrganizations,
  ): Promise<GetOrganizationLightDto> {
    const currentLogoUrl = user.currentOrganization.customData.logoUrl;
    const logoKeyToDelete = currentLogoUrl
      ? this.storageMapper.toObjectKeyFromPublicUrl(currentLogoUrl)
      : null;

    const updatedOrganization = await this.logtoRequests.updateOrganization(
      user.currentOrganization.id,
      {
        customData: {
          ...user.currentOrganization.customData,
          logoUrl: '',
        },
      },
    );

    if (logoKeyToDelete) {
      await this.storageService.deleteFiles([logoKeyToDelete]);
    }

    return this.organizationsMapper.toOrganizationLightDto(updatedOrganization);
  }

  async deleteOrganization(user: LogtoUserWithOrganizations): Promise<void> {
    const members = await this.logtoRequests.getAllOrganizationMembers(
      user.currentOrganization.id,
    );

    const domain = OrganizationDomain.fromLogtoOrganization(
      user.currentOrganization,
      members,
    );

    if (!domain.canDelete()) {
      throw this.exceptions.CANNOT_DELETE_WITH_MULTIPLE_MEMBERS;
    }

    await this.projectsService.deleteOrganizationProjects(
      user.currentOrganization.id,
    );
    await this.logtoRequests.deleteOrganization(user.currentOrganization.id);
  }

  async getOrganizationInformations(
    user: LogtoUserWithOrganizations,
  ): Promise<GetOrganizationLightDto> {
    return this.organizationsMapper.toOrganizationLightDto(
      user.currentOrganization,
    );
  }

  async getOrganizationDetails(
    user: LogtoUserWithOrganizations,
  ): Promise<GetOrganizationDetailsDto> {
    const members = await this.logtoRequests.getAllOrganizationMembers(
      user.currentOrganization.id,
    );

    const domain = OrganizationDomain.fromLogtoOrganization(
      user.currentOrganization,
      members,
    );

    return this.organizationsMapper.toOrganizationDetailsDto(
      user.currentOrganization,
      members,
      domain.owner(),
      domain.admins(),
    );
  }

  async getOrganizationMembers(
    user: LogtoUserWithOrganizations,
    paginatedQueryDto: UsersPaginatedQueryDto,
  ): Promise<PaginationDto<GetUserLightDto[]>> {
    if (!paginatedQueryDto.rolesFilter?.length) {
      const query =
        this.organizationsMapper.toGetOrganizationMembersQuery(
          paginatedQueryDto,
        );
      const { members, totalItemsCount } =
        await this.logtoRequests.getOrganizationMembers(
          user.currentOrganization.id,
          query,
        );

      return toPaginatedDto(
        members,
        paginatedQueryDto,
        totalItemsCount,
        this.usersMapper.toUserLightDto,
      );
    }

    const search = paginatedQueryDto.search?.toLowerCase();
    const filteredMembers = (
      await this.logtoRequests.getAllOrganizationMembers(
        user.currentOrganization.id,
      )
    ).filter(
      (member) =>
        (!search || member.name?.toLowerCase().includes(search)) &&
        member.organizationRoles.some((role) =>
          paginatedQueryDto.rolesFilter?.includes(role.name as UserRoleEnum),
        ),
    );

    return toPaginatedDto(
      filteredMembers,
      paginatedQueryDto,
      filteredMembers.length,
      this.usersMapper.toUserLightDto,
    );
  }

  async createInvitation(
    user: LogtoUserWithOrganizations,
    createInvitationDto: CreateInvitationDto,
  ): Promise<GetInvitationDto> {
    // Per sender, not per organization: anyone can create organizations.
    const sent = await this.logtoRequests.getSentInvitations(user.id);
    const recent = sent.filter((i) => i.createdAt > Date.now() - DAY_MS);
    if (recent.length >= MAX_INVITATIONS_PER_DAY) {
      throw this.exceptions.TOO_MANY_INVITATIONS;
    }

    const invitation = await this.logtoRequests.createOrganizationInvitation(
      user,
      createInvitationDto,
    );
    const organization = await this.logtoRequests.fetchOrganizationInformations(
      user.currentOrganization.id,
    );
    await this.logtoRequests.resendInvitationMessage(
      invitation,
      organization.name,
    );

    return this.organizationsMapper.toInvitationDto(
      invitation,
      organization.name,
    );
  }

  async getOrganizationInvitations(user: LogtoUserWithOrganizations) {
    const invitations = (
      await this.logtoRequests.getOrganizationInvitations(
        user.currentOrganization.id,
      )
    ).filter((i) => i.status !== InvitationStatusEnum.ACCEPTED);

    return this.organizationsMapper.toInvitationDtoFromArray(invitations);
  }

  async getInvitationById(
    invitation: LogtoInvitation,
  ): Promise<GetInvitationDto> {
    const organization = await this.logtoRequests.fetchOrganizationInformations(
      invitation.organizationId,
    );
    return this.organizationsMapper.toInvitationDto(
      invitation,
      organization.name,
    );
  }

  async getUserInvitations(user: LogtoUser): Promise<GetInvitationDto[]> {
    if (!user.primaryEmail) {
      throw this.exceptions.USER_MUST_HAVE_EMAIL_FOR_INVITATIONS;
    }

    const invitations = (
      await this.logtoRequests.getUserInvitations(user.primaryEmail)
    ).filter((i) => i.status === InvitationStatusEnum.PENDING);

    const organizationIds = [
      ...new Set(invitations.map((invitation) => invitation.organizationId)),
    ];
    const organizations = await Promise.all(
      organizationIds.map((id) =>
        this.logtoRequests.fetchOrganizationInformations(id),
      ),
    );
    const names = new Map(organizations.map((org) => [org.id, org.name]));

    return invitations.map((invitation) =>
      this.organizationsMapper.toInvitationDto(
        invitation,
        names.get(invitation.organizationId) ?? '',
      ),
    );
  }

  async updateInvitationStatus(
    user: LogtoUser,
    invitation: LogtoInvitation,
    dto: UpdateInvitationStatusDto,
  ): Promise<void> {
    if (dto.status === UpdateInvitationStatusEnum.ACCEPTED) {
      if (!user.primaryEmail) {
        throw this.exceptions.USER_MUST_HAVE_EMAIL_FOR_INVITATIONS;
      }

      if (user.primaryEmail !== invitation.invitee) {
        throw this.exceptions.INVITATION_NOT_FOR_CURRENT_USER;
      }

      await this.logtoRequests.updateOrganizationInvitationStatus(
        invitation.id,
        dto.status,
        user.id,
      );
    } else if (dto.status === UpdateInvitationStatusEnum.REVOKED) {
      await this.assertCanRevoke(user, invitation);
      await this.logtoRequests.updateOrganizationInvitationStatus(
        invitation.id,
        dto.status,
      );
    }
  }

  /** An admin of the organization cancels it, or the invited person declines it. */
  private async assertCanRevoke(
    user: LogtoUser,
    invitation: LogtoInvitation,
  ): Promise<void> {
    if (user.primaryEmail && user.primaryEmail === invitation.invitee) return;
    const members = await this.logtoRequests.getAllOrganizationMembers(
      invitation.organizationId,
    );
    const isAdmin = members.some(
      (member) =>
        member.id === user.id &&
        member.organizationRoles.some(
          (role) => role.name === UserRoleEnum.ADMIN,
        ),
    );
    if (!isAdmin) throw this.exceptions.INVITATION_NOT_FOR_CURRENT_USER;
  }

  // Note: invitation validations (email check, ownership check) are kept here
  // as they involve external types (LogtoInvitation) that don't belong to OrganizationDomain.

  async transferOwnership(
    user: LogtoUserWithOrganizations,
    newOwner: LogtoUser,
  ): Promise<LogtoOrganization> {
    const domain = OrganizationDomain.fromLogtoOrganization(
      user.currentOrganization,
      await this.logtoRequests.getAllOrganizationMembers(
        user.currentOrganization.id,
      ),
    );

    // The route only checks the admin role; only the current owner may hand it over.
    if (!domain.isOwner(user.id)) {
      throw this.exceptions.NOT_ORGANIZATION_OWNER;
    }

    if (domain.isOwner(newOwner.id)) {
      throw this.exceptions.CANNOT_TRANSFER_TO_YOURSELF;
    }

    if (!domain.isAdmin(newOwner.id)) {
      throw this.exceptions.NEW_OWNER_NOT_ADMIN;
    }

    return this.logtoRequests.updateOrganization(user.currentOrganization.id, {
      customData: {
        ...user.currentOrganization.customData,
        ownerId: newOwner.id,
      },
    });
  }

  async removeUserFromOrganization(
    user: LogtoUserWithOrganizations,
    userToRemove: LogtoUser,
  ): Promise<LogtoOrganization> {
    // The route requires the admin role, so any member may be removed but the owner.
    const members = await this.logtoRequests.getAllOrganizationMembers(
      user.currentOrganization.id,
    );

    const domain = OrganizationDomain.fromLogtoOrganization(
      user.currentOrganization,
      members,
    );

    if (domain.isOwner(userToRemove.id)) {
      throw this.exceptions.CANNOT_REMOVE_OWNER;
    }

    if (!members.some((member) => member.id === userToRemove.id)) {
      throw this.exceptions.USER_NOT_IN_ORGANIZATION;
    }

    await this.logtoRequests.removeUserFromOrganization(
      user.currentOrganization.id,
      userToRemove.id,
    );

    return this.logtoRequests.fetchOrganizationInformations(
      user.currentOrganization.id,
    );
  }
}
