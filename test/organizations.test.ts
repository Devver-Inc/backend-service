// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OrganizationsExceptions } from 'src/organizations/_utils/errors/organizations-exceptions';
import { OrganizationsService } from 'src/organizations/organizations.service';
import { WebhooksService } from 'src/webhooks/webhooks.service';

const member = (id: string, role: string) => ({
  id,
  organizationRoles: [{ name: role }],
});

function setup(members = [member('owner', 'admin')]) {
  const calls: string[] = [];
  const record =
    (name: string) =>
    async (...args: string[]) =>
      void calls.push([name, ...args.slice(0, 2)].join(' '));
  const logto = {
    getAllOrganizationMembers: async () => members,
    fetchOrganizationInformations: async () => ({}),
    deleteOrganization: record('delete organization'),
    removeUserFromOrganization: record('remove'),
    updateOrganizationInvitationStatus: record('invitation'),
    updateOrganization: record('update'),
  };
  const none = {} as never;
  const service = new OrganizationsService(
    none,
    logto as never,
    none,
    none,
    none,
    none,
    new OrganizationsExceptions(),
    { deleteOrganizationProjects: record('delete projects') } as never,
  );
  return { service, calls };
}

const owner = {
  id: 'owner',
  currentOrganization: { id: 'org', customData: { ownerId: 'owner' } },
} as never;

test('removing someone who already left never deletes the organization', async () => {
  const alone = setup();
  await assert.rejects(
    alone.service.removeUserFromOrganization(owner, { id: 'gone' } as never),
    /USER_NOT_IN_ORGANIZATION/,
  );
  assert.deepEqual(alone.calls, []);

  const two = setup([member('owner', 'admin'), member('dev', 'developer')]);
  await two.service.removeUserFromOrganization(owner, { id: 'dev' } as never);
  assert.deepEqual(two.calls, ['remove org dev']);
});

test('an invitation is revoked by an admin of its organization or by the invited person', async () => {
  const { service, calls } = setup([
    member('owner', 'admin'),
    member('viewer', 'viewer'),
  ]);
  const invitation = {
    id: 'inv',
    organizationId: 'org',
    invitee: 'new@x.dev',
  } as never;
  const revoke = (id: string, primaryEmail: string | null = null) =>
    service.updateInvitationStatus({ id, primaryEmail } as never, invitation, {
      status: 'Revoked',
    } as never);
  await assert.rejects(revoke('viewer'), /INVITATION_NOT_FOR_CURRENT_USER/);
  await assert.rejects(revoke('stranger'), /INVITATION_NOT_FOR_CURRENT_USER/);
  assert.deepEqual(calls, []);
  await revoke('owner');
  await revoke('new', 'new@x.dev');
  assert.equal(calls.length, 2);
});

test('a sign-up that fails is an error for Logto, which sends it again', async () => {
  const webhooks = new WebhooksService({
    createAccount: async () => {
      throw new Error('logto is down');
    },
  } as never);
  (webhooks as any).logger = { log: () => {} };
  await assert.rejects(
    webhooks.handleLogtoWebhookEvent({
      event: 'PostRegister',
      user: { id: 'u' },
    } as never),
    /logto is down/,
  );
});

test('a user owns 5 organizations at most, the ones of others do not count', async () => {
  const orgs = (ownerId: string, count: number) =>
    Array.from({ length: count }, () => ({ customData: { ownerId } }));
  const create = (owned: number) =>
    new OrganizationsService(
      { toOrganizationCustomDataType: () => ({}) } as never,
      {
        getUserOrganizations: async () => [
          ...orgs('me', owned),
          ...orgs('other', 9),
        ],
        createOrganization: async () => {
          throw new Error('created');
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new OrganizationsExceptions(),
      {} as never,
    ).createOrganization({ name: 'x' } as never, undefined, {
      id: 'me',
    } as never);
  await assert.rejects(create(4), /created/);
  await assert.rejects(create(5), /TOO_MANY_ORGANIZATIONS/);
});

test('a user sends 50 invitations a day at most', async () => {
  const day = 24 * 60 * 60 * 1000;
  const invite = (today: number, before: number) =>
    new OrganizationsService(
      {} as never,
      {
        getSentInvitations: async () => [
          ...Array(today).fill({ createdAt: Date.now() - 1000 }),
          ...Array(before).fill({ createdAt: Date.now() - day - 1000 }),
        ],
        createOrganizationInvitation: async () => {
          throw new Error('sent');
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new OrganizationsExceptions(),
      {} as never,
    ).createInvitation(owner, {} as never);
  await assert.rejects(invite(49, 100), /sent/);
  await assert.rejects(invite(50, 0), /TOO_MANY_INVITATIONS/);
});

test('only the current owner can transfer ownership', async () => {
  const members = [
    member('owner', 'admin'),
    member('eve', 'admin'),
    member('dev', 'developer'),
  ];
  const asEve = {
    id: 'eve',
    currentOrganization: { id: 'org', customData: { ownerId: 'owner' } },
  } as never;

  // An admin who is not the owner cannot take it.
  const a = setup(members);
  await assert.rejects(
    a.service.transferOwnership(asEve, { id: 'eve' } as never),
    /ONLY_THE_OWNER_CAN_TRANSFER_OWNERSHIP/,
  );
  assert.deepEqual(a.calls, []);

  // The owner can, but only to another admin, and not to themselves.
  const b = setup(members);
  await assert.rejects(
    b.service.transferOwnership(owner, { id: 'owner' } as never),
    /CANNOT_TRANSFER_OWNERSHIP_TO_YOURSELF/,
  );
  await assert.rejects(
    b.service.transferOwnership(owner, { id: 'dev' } as never),
    /NEW_OWNER_MUST_BE_ADMINISTRATOR/,
  );
  await b.service.transferOwnership(owner, { id: 'eve' } as never);
  assert.equal(b.calls.length, 1);
  assert.ok(b.calls[0].startsWith('update org'));
});
