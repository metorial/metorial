import axios, { type AxiosInstance } from 'axios';
import { buildApiServiceError, createApiServiceError } from 'slates';

let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    [...value].some(char => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    throw createApiServiceError('Invalid Google Classroom path segment.', {
      reason: 'google_classroom_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export class ClassroomClient {
  private http: AxiosInstance;

  constructor(config: { token: string }) {
    this.http = axios.create({
      baseURL: 'https://classroom.googleapis.com/v1',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      }
    });
    this.http.interceptors.response.use(undefined, error => {
      throw buildApiServiceError(error, {
        providerLabel: 'Google Classroom',
        operation: 'request',
        reason: 'google_classroom_api_error',
        nestedKeys: ['error', 'errors']
      });
    });
  }

  // ── Courses ──

  async listCourses(params?: {
    studentId?: string;
    teacherId?: string;
    courseStates?: string[];
    pageSize?: number;
    pageToken?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.studentId) queryParams.studentId = params.studentId;
    if (params?.teacherId) queryParams.teacherId = params.teacherId;
    if (params?.courseStates) queryParams.courseStates = params.courseStates;
    if (params?.pageSize) queryParams.pageSize = params.pageSize;
    if (params?.pageToken) queryParams.pageToken = params.pageToken;

    let response = await this.http.get('/courses', { params: queryParams });
    return response.data;
  }

  async getCourse(courseId: string) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}`);
    return response.data;
  }

  async createCourse(course: {
    name: string;
    section?: string;
    descriptionHeading?: string;
    description?: string;
    room?: string;
    ownerId?: string;
    courseState?: string;
  }) {
    let response = await this.http.post('/courses', course);
    return response.data;
  }

  async updateCourse(courseId: string, course: Record<string, any>, updateMask: string) {
    let response = await this.http.patch(`/courses/${safeSegment(courseId)}`, course, {
      params: { updateMask }
    });
    return response.data;
  }

  async deleteCourse(courseId: string) {
    let response = await this.http.delete(`/courses/${safeSegment(courseId)}`);
    return response.data;
  }

  // ── Course Aliases ──

  async listCourseAliases(courseId: string, pageSize?: number, pageToken?: string) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/aliases`, {
      params: { pageSize, pageToken }
    });
    return response.data;
  }

  async createCourseAlias(courseId: string, alias: string) {
    let response = await this.http.post(`/courses/${safeSegment(courseId)}/aliases`, {
      alias
    });
    return response.data;
  }

  async deleteCourseAlias(courseId: string, alias: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/aliases/${safeSegment(alias)}`
    );
    return response.data;
  }

  // ── Teachers ──

  async listTeachers(courseId: string, pageSize?: number, pageToken?: string) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/teachers`, {
      params: { pageSize, pageToken }
    });
    return response.data;
  }

  async getTeacher(courseId: string, userId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/teachers/${safeSegment(userId)}`
    );
    return response.data;
  }

  async addTeacher(courseId: string, userId: string) {
    let response = await this.http.post(`/courses/${safeSegment(courseId)}/teachers`, {
      userId
    });
    return response.data;
  }

  async removeTeacher(courseId: string, userId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/teachers/${safeSegment(userId)}`
    );
    return response.data;
  }

  // ── Students ──

  async listStudents(courseId: string, pageSize?: number, pageToken?: string) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/students`, {
      params: { pageSize, pageToken }
    });
    return response.data;
  }

  async getStudent(courseId: string, userId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/students/${safeSegment(userId)}`
    );
    return response.data;
  }

  async addStudent(courseId: string, enrollmentCode?: string, userId?: string) {
    let body: Record<string, any> = {};
    if (userId) body.userId = userId;
    let params: Record<string, any> = {};
    if (enrollmentCode) params.enrollmentCode = enrollmentCode;
    let response = await this.http.post(`/courses/${safeSegment(courseId)}/students`, body, {
      params
    });
    return response.data;
  }

  async removeStudent(courseId: string, userId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/students/${safeSegment(userId)}`
    );
    return response.data;
  }

  // ── Invitations ──

  async listInvitations(params?: {
    courseId?: string;
    userId?: string;
    pageSize?: number;
    pageToken?: string;
  }) {
    let response = await this.http.get('/invitations', { params });
    return response.data;
  }

  async createInvitation(courseId: string, userId: string, role: string) {
    let response = await this.http.post('/invitations', { courseId, userId, role });
    return response.data;
  }

  async deleteInvitation(invitationId: string) {
    let response = await this.http.delete(`/invitations/${safeSegment(invitationId)}`);
    return response.data;
  }

  async acceptInvitation(invitationId: string) {
    let response = await this.http.post(`/invitations/${safeSegment(invitationId)}:accept`);
    return response.data;
  }

  // ── CourseWork ──

  async listCourseWork(
    courseId: string,
    params?: {
      courseWorkStates?: string[];
      orderBy?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/courseWork`, {
      params
    });
    return response.data;
  }

  async getCourseWork(courseId: string, courseWorkId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}`
    );
    return response.data;
  }

  async createCourseWork(courseId: string, courseWork: Record<string, any>) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWork`,
      courseWork
    );
    return response.data;
  }

  async updateCourseWork(
    courseId: string,
    courseWorkId: string,
    courseWork: Record<string, any>,
    updateMask: string
  ) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}`,
      courseWork,
      {
        params: { updateMask }
      }
    );
    return response.data;
  }

  async deleteCourseWork(courseId: string, courseWorkId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}`
    );
    return response.data;
  }

  // ── Student Submissions ──

  async listStudentSubmissions(
    courseId: string,
    courseWorkId: string,
    params?: {
      userId?: string;
      states?: string[];
      late?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions`,
      { params }
    );
    return response.data;
  }

  async getStudentSubmission(courseId: string, courseWorkId: string, submissionId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions/${safeSegment(submissionId)}`
    );
    return response.data;
  }

  async patchStudentSubmission(
    courseId: string,
    courseWorkId: string,
    submissionId: string,
    submission: Record<string, any>,
    updateMask: string
  ) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions/${safeSegment(submissionId)}`,
      submission,
      { params: { updateMask } }
    );
    return response.data;
  }

  async turnInStudentSubmission(courseId: string, courseWorkId: string, submissionId: string) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions/${safeSegment(submissionId)}:turnIn`
    );
    return response.data;
  }

  async returnStudentSubmission(courseId: string, courseWorkId: string, submissionId: string) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions/${safeSegment(submissionId)}:return`
    );
    return response.data;
  }

  async reclaimStudentSubmission(
    courseId: string,
    courseWorkId: string,
    submissionId: string
  ) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/studentSubmissions/${safeSegment(submissionId)}:reclaim`
    );
    return response.data;
  }

  // ── CourseWork Materials ──

  async listCourseWorkMaterials(
    courseId: string,
    params?: {
      courseWorkMaterialStates?: string[];
      orderBy?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWorkMaterials`,
      { params }
    );
    return response.data;
  }

  async getCourseWorkMaterial(courseId: string, materialId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWorkMaterials/${safeSegment(materialId)}`
    );
    return response.data;
  }

  async createCourseWorkMaterial(courseId: string, material: Record<string, any>) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWorkMaterials`,
      material
    );
    return response.data;
  }

  async updateCourseWorkMaterial(
    courseId: string,
    materialId: string,
    material: Record<string, any>,
    updateMask: string
  ) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/courseWorkMaterials/${safeSegment(materialId)}`,
      material,
      { params: { updateMask } }
    );
    return response.data;
  }

  async deleteCourseWorkMaterial(courseId: string, materialId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/courseWorkMaterials/${safeSegment(materialId)}`
    );
    return response.data;
  }

  // ── Announcements ──

  async listAnnouncements(
    courseId: string,
    params?: {
      announcementStates?: string[];
      orderBy?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/announcements`, {
      params
    });
    return response.data;
  }

  async getAnnouncement(courseId: string, announcementId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/announcements/${safeSegment(announcementId)}`
    );
    return response.data;
  }

  async createAnnouncement(courseId: string, announcement: Record<string, any>) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/announcements`,
      announcement
    );
    return response.data;
  }

  async updateAnnouncement(
    courseId: string,
    announcementId: string,
    announcement: Record<string, any>,
    updateMask: string
  ) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/announcements/${safeSegment(announcementId)}`,
      announcement,
      { params: { updateMask } }
    );
    return response.data;
  }

  async deleteAnnouncement(courseId: string, announcementId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/announcements/${safeSegment(announcementId)}`
    );
    return response.data;
  }

  // ── Topics ──

  async listTopics(courseId: string, pageSize?: number, pageToken?: string) {
    let response = await this.http.get(`/courses/${safeSegment(courseId)}/topics`, {
      params: { pageSize, pageToken }
    });
    return response.data;
  }

  async getTopic(courseId: string, topicId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/topics/${safeSegment(topicId)}`
    );
    return response.data;
  }

  async createTopic(courseId: string, name: string) {
    let response = await this.http.post(`/courses/${safeSegment(courseId)}/topics`, { name });
    return response.data;
  }

  async updateTopic(courseId: string, topicId: string, name: string) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/topics/${safeSegment(topicId)}`,
      { name },
      { params: { updateMask: 'name' } }
    );
    return response.data;
  }

  async deleteTopic(courseId: string, topicId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/topics/${safeSegment(topicId)}`
    );
    return response.data;
  }

  // ── Rubrics ──

  async listRubrics(
    courseId: string,
    courseWorkId: string,
    pageSize?: number,
    pageToken?: string
  ) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/rubrics`,
      { params: { pageSize, pageToken } }
    );
    return response.data;
  }

  async getRubric(courseId: string, courseWorkId: string, rubricId: string) {
    let response = await this.http.get(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/rubrics/${safeSegment(rubricId)}`
    );
    return response.data;
  }

  async createRubric(courseId: string, courseWorkId: string, rubric: Record<string, any>) {
    let response = await this.http.post(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/rubrics`,
      rubric
    );
    return response.data;
  }

  async updateRubric(
    courseId: string,
    courseWorkId: string,
    rubricId: string,
    rubric: Record<string, any>,
    updateMask: string
  ) {
    let response = await this.http.patch(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/rubrics/${safeSegment(rubricId)}`,
      rubric,
      { params: { updateMask } }
    );
    return response.data;
  }

  async deleteRubric(courseId: string, courseWorkId: string, rubricId: string) {
    let response = await this.http.delete(
      `/courses/${safeSegment(courseId)}/courseWork/${safeSegment(courseWorkId)}/rubrics/${safeSegment(rubricId)}`
    );
    return response.data;
  }

  // ── Guardians ──

  async listGuardians(studentId: string, pageSize?: number, pageToken?: string) {
    let response = await this.http.get(`/userProfiles/${safeSegment(studentId)}/guardians`, {
      params: { pageSize, pageToken }
    });
    return response.data;
  }

  async getGuardian(studentId: string, guardianId: string) {
    let response = await this.http.get(
      `/userProfiles/${safeSegment(studentId)}/guardians/${safeSegment(guardianId)}`
    );
    return response.data;
  }

  async deleteGuardian(studentId: string, guardianId: string) {
    let response = await this.http.delete(
      `/userProfiles/${safeSegment(studentId)}/guardians/${safeSegment(guardianId)}`
    );
    return response.data;
  }

  async listGuardianInvitations(
    studentId: string,
    params?: {
      states?: string[];
      invitedEmailAddress?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ) {
    let response = await this.http.get(
      `/userProfiles/${safeSegment(studentId)}/guardianInvitations`,
      {
        params
      }
    );
    return response.data;
  }

  async createGuardianInvitation(studentId: string, invitedEmailAddress: string) {
    let response = await this.http.post(
      `/userProfiles/${safeSegment(studentId)}/guardianInvitations`,
      {
        invitedEmailAddress
      }
    );
    return response.data;
  }

  async patchGuardianInvitation(studentId: string, invitationId: string, state: string) {
    let response = await this.http.patch(
      `/userProfiles/${safeSegment(studentId)}/guardianInvitations/${safeSegment(invitationId)}`,
      { state },
      { params: { updateMask: 'state' } }
    );
    return response.data;
  }

  // ── User Profiles ──

  async getUserProfile(userId: string) {
    let response = await this.http.get(`/userProfiles/${safeSegment(userId)}`);
    return response.data;
  }

  // ── Push Notifications / Registrations ──

  async createRegistration(registration: {
    feed: {
      feedType: string;
      courseRosterChangesInfo?: { courseId: string };
      courseWorkChangesInfo?: { courseId: string };
    };
    cloudPubsubTopic: {
      topicName: string;
    };
  }) {
    let response = await this.http.post('/registrations', registration);
    return response.data;
  }
}
