import { ApiError } from '../middleware.js';

export function createClerkProvisioner(client) {
  return {
    async ensureUser({ id, email, name }) {
      const result = await client.users.getUserList({ externalId: [id], limit: 2 });
      if (result.data.length) {
        const account = result.data[0];
        if (account.externalId !== id || !account.emailAddresses.some(e => e.emailAddress.toLowerCase() === email)) throw new ApiError(409, 'Provider identity conflict requires explicit linking');
        return account;
      }
      const existing = await client.users.getUserList({ emailAddress: [email], limit: 1 });
      if (existing.data.length) throw new ApiError(409, 'Existing Clerk identity requires explicit account linking');
      try { return await client.users.createUser({ externalId: id, emailAddress: [email], firstName: name, skipPasswordRequirement: true }); }
      catch { throw new ApiError(502, 'Identity provisioning failed'); }
    },
  };
}
