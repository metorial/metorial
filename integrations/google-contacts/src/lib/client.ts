import {
  assertGooglePeopleResourceName,
  type ContactInput,
  DEFAULT_PERSON_FIELDS,
  googlePeopleApiError,
  READONLY_PERSON_FIELDS
} from '@slates/google-people-recipes';
import axios from 'axios';

let api = axios.create({
  baseURL: 'https://people.googleapis.com/v1/',
  allowAbsoluteUrls: false
});

// Pause between the empty-query warmup and the real search; Google's search cache is lazy.
let OTHER_CONTACTS_SEARCH_WARMUP_DELAY_MS = 1000;

let wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// https://developers.google.com/people/api/rest/v1/people#Name
let toPerson = (contact: ContactInput) => ({
  ...contact,
  names: contact.names?.map(({ prefix, suffix, ...name }) => ({
    ...name,
    honorificPrefix: prefix,
    honorificSuffix: suffix
  }))
});

export class Client {
  private headers: Record<string, string>;

  constructor(config: { token: string }) {
    this.headers = {
      Authorization: `Bearer ${config.token}`
    };
  }

  // ---- People / Contacts ----

  async createContact(contactData: ContactInput) {
    let response = await api.post('people:createContact', toPerson(contactData), {
      params: { personFields: DEFAULT_PERSON_FIELDS },
      headers: this.headers
    });
    return response.data;
  }

  async updateContact(
    resourceName: string,
    contactData: ContactInput,
    etag: string,
    updatePersonFields: string
  ) {
    assertGooglePeopleResourceName(resourceName, 'person');
    let body = {
      ...toPerson(contactData),
      etag
    };
    let response = await api.patch(`${resourceName}:updateContact`, body, {
      params: {
        updatePersonFields,
        personFields: DEFAULT_PERSON_FIELDS
      },
      headers: this.headers
    });
    return response.data;
  }

  async deleteContact(resourceName: string) {
    assertGooglePeopleResourceName(resourceName, 'person');
    await api.delete(`${resourceName}:deleteContact`, {
      headers: this.headers
    });
  }

  async batchGetContacts(resourceNames: string[], personFields?: string) {
    try {
      let params = new URLSearchParams();
      for (let resourceName of resourceNames) {
        params.append('resourceNames', resourceName);
      }
      params.set('personFields', personFields || DEFAULT_PERSON_FIELDS);

      let response = await api.get('people:batchGet', {
        params,
        headers: this.headers
      });
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'batch get contacts');
    }
  }

  async getMyProfile(personFields: string) {
    try {
      let response = await api.get('people/me', {
        params: {
          personFields
        },
        headers: this.headers
      });
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'get authenticated profile');
    }
  }

  async updateContactPhoto(resourceName: string, photoBytes: string) {
    assertGooglePeopleResourceName(resourceName, 'person');
    try {
      let response = await api.patch(
        `${resourceName}:updateContactPhoto`,
        {
          photoBytes,
          personFields: 'names,emailAddresses,photos'
        },
        { headers: this.headers }
      );
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'update contact photo');
    }
  }

  async deleteContactPhoto(resourceName: string) {
    assertGooglePeopleResourceName(resourceName, 'person');
    try {
      let response = await api.delete(`${resourceName}:deleteContactPhoto`, {
        params: { personFields: 'names,emailAddresses,photos' },
        headers: this.headers
      });
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'delete contact photo');
    }
  }

  async batchCreateContacts(contacts: ContactInput[]) {
    try {
      let response = await api.post(
        'people:batchCreateContacts',
        {
          contacts: contacts.map(contact => ({ contactPerson: toPerson(contact) })),
          readMask: DEFAULT_PERSON_FIELDS
        },
        { headers: this.headers }
      );
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'batch create contacts');
    }
  }

  async batchUpdateContacts(
    contacts: Record<string, ContactInput & Record<string, unknown>>,
    updateMask: string
  ) {
    try {
      let response = await api.post(
        'people:batchUpdateContacts',
        {
          contacts: Object.fromEntries(
            Object.entries(contacts).map(([name, contact]) => [name, toPerson(contact)])
          ),
          updateMask,
          readMask: DEFAULT_PERSON_FIELDS
        },
        { headers: this.headers }
      );
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'batch update contacts');
    }
  }

  async batchDeleteContacts(resourceNames: string[]) {
    try {
      await api.post(
        'people:batchDeleteContacts',
        { resourceNames },
        { headers: this.headers }
      );
    } catch (error) {
      throw googlePeopleApiError(error, 'batch delete contacts');
    }
  }

  // ---- Contact Groups ----

  async listContactGroups(pageSize?: number, pageToken?: string) {
    let response = await api.get('contactGroups', {
      params: {
        pageSize: pageSize || 100,
        pageToken,
        groupFields: 'name,groupType,memberCount,clientData'
      },
      headers: this.headers
    });
    return response.data;
  }

  async getContactGroup(resourceName: string, maxMembers?: number) {
    assertGooglePeopleResourceName(resourceName, 'contactGroup');
    let response = await api.get(resourceName, {
      params: {
        maxMembers: maxMembers || 100,
        groupFields: 'name,groupType,memberCount,clientData'
      },
      headers: this.headers
    });
    return response.data;
  }

  async createContactGroup(name: string, clientData?: Array<{ key: string; value: string }>) {
    let response = await api.post(
      'contactGroups',
      {
        contactGroup: {
          name,
          clientData
        }
      },
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async updateContactGroup(
    resourceName: string,
    name: string,
    etag?: string,
    clientData?: Array<{ key: string; value: string }>
  ) {
    assertGooglePeopleResourceName(resourceName, 'contactGroup');
    let response = await api.put(
      resourceName,
      {
        contactGroup: {
          name,
          etag,
          clientData
        }
      },
      {
        params: {
          updateGroupFields: 'name,clientData'
        },
        headers: this.headers
      }
    );
    return response.data;
  }

  async deleteContactGroup(resourceName: string, deleteContacts?: boolean) {
    assertGooglePeopleResourceName(resourceName, 'contactGroup');
    await api.delete(resourceName, {
      params: { deleteContacts: deleteContacts || false },
      headers: this.headers
    });
  }

  async modifyContactGroupMembers(
    resourceName: string,
    addResourceNames?: string[],
    removeResourceNames?: string[]
  ) {
    assertGooglePeopleResourceName(resourceName, 'contactGroup');
    let response = await api.post(
      `${resourceName}/members:modify`,
      {
        resourceNamesToAdd: addResourceNames,
        resourceNamesToRemove: removeResourceNames
      },
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  // ---- Other Contacts ----

  async listOtherContacts(pageSize?: number, pageToken?: string) {
    try {
      let response = await api.get('otherContacts', {
        params: {
          pageSize: pageSize || 100,
          pageToken,
          readMask: READONLY_PERSON_FIELDS
        },
        headers: this.headers
      });
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'list other contacts');
    }
  }

  async searchOtherContacts(query: string, pageSize?: number) {
    // otherContacts.search reads a lazily updated cache. Google documents sending a
    // warmup request with an empty query first, then searching after a short pause:
    // https://developers.google.com/people/v1/other-contacts
    let warmedUp = false;
    try {
      await api.get('otherContacts:search', {
        params: { query: '', readMask: READONLY_PERSON_FIELDS },
        headers: this.headers
      });
      warmedUp = true;
    } catch {
      // The warmup only refreshes the cache. Any persistent failure (auth, scope,
      // quota) is reported by the real search request below.
    }

    if (warmedUp) {
      await wait(OTHER_CONTACTS_SEARCH_WARMUP_DELAY_MS);
    }

    try {
      let response = await api.get('otherContacts:search', {
        params: {
          query,
          readMask: READONLY_PERSON_FIELDS,
          // Google caps search pageSize at 30 itself; default to that cap instead of 10.
          pageSize: pageSize || 30
        },
        headers: this.headers
      });
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'search other contacts');
    }
  }

  async copyOtherContactToMyContacts(resourceName: string) {
    assertGooglePeopleResourceName(resourceName, 'otherContact');
    try {
      let response = await api.post(
        `${resourceName}:copyOtherContactToMyContactsGroup`,
        {
          copyMask: READONLY_PERSON_FIELDS,
          readMask: DEFAULT_PERSON_FIELDS
        },
        {
          headers: this.headers
        }
      );
      return response.data;
    } catch (error) {
      throw googlePeopleApiError(error, 'copy other contact to my contacts');
    }
  }

  // ---- Directory ----

  async listDirectoryPeople(params: {
    pageSize?: number;
    pageToken?: string;
    sources: string[];
    readMask?: string;
  }) {
    let searchParams = new URLSearchParams();
    searchParams.set('pageSize', String(params.pageSize || 100));
    if (params.pageToken) {
      searchParams.set('pageToken', params.pageToken);
    }
    for (let source of params.sources) {
      searchParams.append('sources', source);
    }
    searchParams.set('readMask', params.readMask || DEFAULT_PERSON_FIELDS);

    let response = await api.get('people:listDirectoryPeople', {
      params: searchParams,
      headers: this.headers
    });
    return response.data;
  }

  async searchDirectoryPeople(params: {
    query: string;
    pageSize?: number;
    pageToken?: string;
    sources: string[];
    readMask?: string;
  }) {
    let searchParams = new URLSearchParams();
    searchParams.set('query', params.query);
    searchParams.set('pageSize', String(params.pageSize || 30));
    if (params.pageToken) {
      searchParams.set('pageToken', params.pageToken);
    }
    for (let source of params.sources) {
      searchParams.append('sources', source);
    }
    searchParams.set('readMask', params.readMask || DEFAULT_PERSON_FIELDS);

    let response = await api.get('people:searchDirectoryPeople', {
      params: searchParams,
      headers: this.headers
    });
    return response.data;
  }
}
