import 'dotenv/config';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { ObjectId } from 'mongodb';

import { connectDB, getDB } from './config/db';
import {
  AuthRequest,
  verifyToken,
  verifyStudent,
  verifyTutor,
  verifyAdmin,
} from './middlewares/auth';

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());
// Server Health Check
app.get('/', (req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: 'MentorLagbe Server is Running!',
  });
});

// Get Public Platform Statistics
app.get('/statistics', async (req: Request, res: Response) => {
  try {
    const db = getDB();

    const [totalStudents, totalTutors, totalTuitions] = await Promise.all([
      db.collection('users').countDocuments({ role: 'student' }),
      db.collection('users').countDocuments({ role: 'tutor' }),
      db.collection('tuitions').countDocuments({
        approvalStatus: 'approved',
        isActive: true,
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        totalStudents,
        totalTutors,
        totalTuitions,
      },
    });
  } catch (error) {
    console.error('Failed to fetch public statistics:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to fetch platform statistics',
    });
  }
});

// Get Approved and Active Tuitions with Search and Filters
app.get('/tuitions', async (req: Request, res: Response) => {
  try {
    const search = String(req.query.search || '').trim();
    const subject = String(req.query.subject || '').trim();
    const classLevel = String(req.query.classLevel || '').trim();
    const mode = String(req.query.mode || '').trim();
    const limit = Number(req.query.limit);

    const filters: Record<string, unknown> = {
      approvalStatus: 'approved',
      isActive: true,
    };

    if (search) {
      const safeSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      filters.$or = [
        { title: { $regex: safeSearch, $options: 'i' } },
        { subject: { $regex: safeSearch, $options: 'i' } },
      ];
    }

    if (subject) filters.subject = subject;
    if (classLevel) filters.classLevel = classLevel;
    if (mode) filters.mode = mode;

    let query = getDB()
      .collection('tuitions')
      .find(filters)
      .sort({ createdAt: -1 });

    if (Number.isInteger(limit) && limit > 0) {
      query = query.limit(Math.min(limit, 50));
    }

    const tuitions = await query.toArray();

    res.status(200).json({
      success: true,
      message: 'Tuitions fetched successfully',
      data: tuitions,
    });
  } catch (error) {
    console.error('Failed to fetch tuitions:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to fetch tuitions',
    });
  }
});

// Get Single Tuition Details by ID
app.get('/tuitions/:id', async (req: Request, res: Response) => {
  try {
    const paramId = req.params.id;
    const id = Array.isArray(paramId) ? paramId[0] : paramId;

    if (!id || !ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: 'Invalid tuition ID',
      });
      return;
    }

    const tuition = await getDB()
      .collection('tuitions')
      .findOne({
        _id: new ObjectId(id),
        approvalStatus: 'approved',
        isActive: true,
      });

    if (!tuition) {
      res.status(404).json({
        success: false,
        message: 'Tuition not found',
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Tuition details fetched successfully',
      data: tuition,
    });
  } catch (error) {
    console.error('Failed to fetch tuition details:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to fetch tuition details',
    });
  }
});

// Create New Tuition (Tutor Only)
app.post(
  '/tuitions',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        title,
        subject,
        classLevel,
        mode,
        location,
        monthlyFee,
        daysPerWeek,
        bannerImage,
        description,
      } = req.body;

      const tutorEmail = req.user?.email;

      if (!tutorEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const validModes = ['Online', 'Offline', 'Both'];
      const requiresLocation = mode === 'Offline' || mode === 'Both';

      const validStrings =
        typeof title === 'string' &&
        title.trim().length > 0 &&
        typeof subject === 'string' &&
        subject.trim().length > 0 &&
        typeof classLevel === 'string' &&
        classLevel.trim().length > 0 &&
        typeof bannerImage === 'string' &&
        bannerImage.trim().length > 0 &&
        typeof description === 'string' &&
        description.trim().length > 0;

      const validLocation =
        !requiresLocation ||
        (typeof location === 'string' && location.trim().length > 0);

      if (
        !validStrings ||
        !validModes.includes(mode) ||
        !validLocation ||
        !Number.isFinite(Number(monthlyFee)) ||
        Number(monthlyFee) <= 0 ||
        !Number.isInteger(Number(daysPerWeek)) ||
        Number(daysPerWeek) < 1 ||
        Number(daysPerWeek) > 7
      ) {
        res.status(400).json({
          success: false,
          message: 'Please provide all valid tuition information',
        });
        return;
      }

      const db = getDB();

      const user = await db.collection('users').findOne({ email: tutorEmail });

      if (!user) {
        res.status(404).json({
          success: false,
          message: 'Tutor account not found',
        });
        return;
      }

      // Free Plan: Maximum 2 Tuition Posts
      const totalTuitions = await db
        .collection('tuitions')
        .countDocuments({ tutorEmail });

      if (user.plan !== 'pro' && totalTuitions >= 2) {
        res.status(403).json({
          success: false,
          message:
            'Free plan allows only 2 tuition posts. Upgrade to Pro for unlimited posts.',
        });
        return;
      }

      const newTuition = {
        title: title.trim(),
        subject: subject.trim(),
        classLevel: classLevel.trim(),
        mode,
        location: requiresLocation ? location.trim() : '',
        monthlyFee: Number(monthlyFee),
        daysPerWeek: Number(daysPerWeek),
        bannerImage: bannerImage.trim(),
        description: description.trim(),
        tutorName: user.name || 'Tutor',
        tutorEmail,
        approvalStatus: 'pending',
        isActive: true,
        createdAt: new Date(),
      };

      const result = await db.collection('tuitions').insertOne(newTuition);

      res.status(201).json({
        success: true,
        message: 'Tuition submitted successfully. Waiting for admin approval.',
        data: {
          _id: result.insertedId,
          ...newTuition,
        },
      });
    } catch (error) {
      console.error('Failed to create tuition:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to create tuition',
      });
    }
  },
);

// Get All Tuitions Posted by Logged-in Tutor
app.get(
  '/tutor/my-tuitions',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const tutorEmail = req.user?.email;

      if (!tutorEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const tuitions = await getDB()
        .collection('tuitions')
        .find({ tutorEmail })
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Your tuitions fetched successfully',
        data: tuitions,
      });
    } catch (error) {
      console.error('Failed to fetch tutor tuitions:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to fetch your tuitions',
      });
    }
  },
);

// Update Tutor's Tuition
// Also used to change Active/Closed status
app.patch(
  '/tutor/my-tuitions/:id',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const tutorEmail = req.user?.email;

      if (!tutorEmail || !id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid request',
        });
        return;
      }

      const db = getDB();
      const tuitions = db.collection('tuitions');

      // Find tuition owned by the logged-in tutor
      const existingTuition = await tuitions.findOne({
        _id: new ObjectId(id),
        tutorEmail,
      });

      if (!existingTuition) {
        res.status(404).json({
          success: false,
          message: 'Tuition not found',
        });
        return;
      }

      const allowedFields = [
        'title',
        'subject',
        'classLevel',
        'mode',
        'location',
        'monthlyFee',
        'daysPerWeek',
        'bannerImage',
        'description',
        'isActive',
      ];

      const updates: Record<string, unknown> = {};

      for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
          updates[field] = req.body[field];
        }
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({
          success: false,
          message: 'No update information provided',
        });
        return;
      }

      // Validate tuition mode
      const validModes = ['Online', 'Offline', 'Both'];

      const effectiveMode =
        updates.mode !== undefined
          ? String(updates.mode)
          : String(existingTuition.mode);

      if (!validModes.includes(effectiveMode)) {
        res.status(400).json({
          success: false,
          message: 'Invalid tuition mode',
        });
        return;
      }

      // Validate monthly fee
      if (
        updates.monthlyFee !== undefined &&
        (!Number.isFinite(Number(updates.monthlyFee)) ||
          Number(updates.monthlyFee) <= 0)
      ) {
        res.status(400).json({
          success: false,
          message: 'Invalid monthly fee',
        });
        return;
      }

      // Validate days per week
      if (
        updates.daysPerWeek !== undefined &&
        (!Number.isInteger(Number(updates.daysPerWeek)) ||
          Number(updates.daysPerWeek) < 1 ||
          Number(updates.daysPerWeek) > 7)
      ) {
        res.status(400).json({
          success: false,
          message: 'Invalid days per week',
        });
        return;
      }

      // Validate active status
      if (
        updates.isActive !== undefined &&
        typeof updates.isActive !== 'boolean'
      ) {
        res.status(400).json({
          success: false,
          message: 'Invalid active status',
        });
        return;
      }

      // Validate required text fields
      const stringFields = [
        'title',
        'subject',
        'classLevel',
        'bannerImage',
        'description',
      ];

      for (const field of stringFields) {
        if (updates[field] !== undefined) {
          if (
            typeof updates[field] !== 'string' ||
            !(updates[field] as string).trim()
          ) {
            res.status(400).json({
              success: false,
              message: `Invalid ${field}`,
            });
            return;
          }

          updates[field] = (updates[field] as string).trim();
        }
      }

      // Online tuition does not require a location
      const requiresLocation =
        effectiveMode === 'Offline' || effectiveMode === 'Both';

      const location =
        updates.location !== undefined
          ? updates.location
          : existingTuition.location;

      if (requiresLocation) {
        if (typeof location !== 'string' || !location.trim()) {
          res.status(400).json({
            success: false,
            message: 'Location is required for Offline or Both mode',
          });
          return;
        }

        updates.location = location.trim();
      } else {
        updates.location = '';
      }

      // Convert numeric values
      if (updates.monthlyFee !== undefined) {
        updates.monthlyFee = Number(updates.monthlyFee);
      }

      if (updates.daysPerWeek !== undefined) {
        updates.daysPerWeek = Number(updates.daysPerWeek);
      }

      const result = await tuitions.updateOne(
        {
          _id: new ObjectId(id),
          tutorEmail,
        },
        {
          $set: updates,
        },
      );

      if (!result.matchedCount) {
        res.status(404).json({
          success: false,
          message: 'Tuition not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: 'Tuition updated successfully',
      });
    } catch (error) {
      console.error('Failed to update tuition:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to update tuition',
      });
    }
  },
);

// Delete Tutor's Tuition
app.delete(
  '/tutor/my-tuitions/:id',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const tutorEmail = req.user?.email;

      if (!tutorEmail || !id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid request',
        });
        return;
      }

      const result = await getDB()
        .collection('tuitions')
        .deleteOne({
          _id: new ObjectId(id),
          tutorEmail,
        });

      if (!result.deletedCount) {
        res.status(404).json({
          success: false,
          message: 'Tuition not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: 'Tuition deleted successfully',
      });
    } catch (error) {
      console.error('Failed to delete tuition:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to delete tuition',
      });
    }
  },
);

// Get Tutor Dashboard Statistics
app.get(
  '/tutor/dashboard/stats',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const tutorEmail = req.user?.email;

      if (!tutorEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const db = getDB();

      const totalTuitions = await db
        .collection('tuitions')
        .countDocuments({ tutorEmail });

      const approvedTuitions = await db.collection('tuitions').countDocuments({
        tutorEmail,
        approvalStatus: 'approved',
        isActive: true,
      });

      const totalApplicants = await db
        .collection('applications')
        .countDocuments({ tutorEmail });

      const user = await db
        .collection('users')
        .findOne({ email: tutorEmail }, { projection: { plan: 1 } });

      res.status(200).json({
        success: true,
        message: 'Tutor statistics fetched successfully',
        data: {
          totalTuitions,
          approvedTuitions,
          totalApplicants,
          currentPlan: user?.plan || 'free',
        },
      });
    } catch (error) {
      console.error('Failed to fetch tutor statistics:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to fetch tutor statistics',
      });
    }
  },
);

// Submit Tuition Application (Student Only)
app.post(
  '/applications',
  verifyToken,
  verifyStudent,
  async (req: AuthRequest, res: Response) => {
    try {
      const { tuitionId, studentPhone, preferredSchedule, studentNote } =
        req.body;

      const studentEmail = req.user?.email;

      if (!studentEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      if (
        typeof tuitionId !== 'string' ||
        !ObjectId.isValid(tuitionId) ||
        typeof studentPhone !== 'string' ||
        !studentPhone.trim() ||
        typeof preferredSchedule !== 'string' ||
        !preferredSchedule.trim() ||
        typeof studentNote !== 'string' ||
        !studentNote.trim()
      ) {
        res.status(400).json({
          success: false,
          message: 'Please provide all application information',
        });
        return;
      }

      const db = getDB();

      const tuition = await db.collection('tuitions').findOne({
        _id: new ObjectId(tuitionId),
        approvalStatus: 'approved',
        isActive: true,
      });

      if (!tuition) {
        res.status(404).json({
          success: false,
          message: 'Tuition is not available',
        });
        return;
      }

      const existingApplication = await db.collection('applications').findOne({
        tuitionId: new ObjectId(tuitionId),
        studentEmail,
      });

      if (existingApplication) {
        res.status(409).json({
          success: false,
          message: 'You have already applied for this tuition',
        });
        return;
      }

      const student = await db.collection('users').findOne({
        email: studentEmail,
      });

      if (!student) {
        res.status(404).json({
          success: false,
          message: 'Student account not found',
        });
        return;
      }

      const application = {
        tuitionId: new ObjectId(tuitionId),
        tuitionTitle: tuition.title,
        subject: tuition.subject,
        monthlyFee: tuition.monthlyFee,
        tutorEmail: tuition.tutorEmail,
        studentName: student.name || 'Student',
        studentEmail,
        studentPhone: studentPhone.trim(),
        preferredSchedule: preferredSchedule.trim(),
        studentNote: studentNote.trim(),
        status: 'pending',
        appliedAt: new Date(),
      };

      const result = await db.collection('applications').insertOne(application);

      res.status(201).json({
        success: true,
        message: 'Your application has been submitted successfully',
        data: {
          _id: result.insertedId,
          ...application,
        },
      });
    } catch (error) {
      console.error('Failed to submit application:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to submit application',
      });
    }
  },
);

// Get Student Dashboard Statistics
app.get(
  '/student/dashboard/stats',
  verifyToken,
  verifyStudent,
  async (req: AuthRequest, res: Response) => {
    try {
      const studentEmail = req.user?.email;

      if (!studentEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const applications = getDB().collection('applications');

      const [totalApplications, pendingApplications, acceptedApplications] =
        await Promise.all([
          applications.countDocuments({ studentEmail }),
          applications.countDocuments({ studentEmail, status: 'pending' }),
          applications.countDocuments({ studentEmail, status: 'accepted' }),
        ]);

      res.status(200).json({
        success: true,
        message: 'Student statistics fetched successfully',
        data: {
          totalApplications,
          pendingApplications,
          acceptedApplications,
        },
      });
    } catch (error) {
      console.error('Failed to fetch student statistics:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to fetch student statistics',
      });
    }
  },
);

// Get Applications for Logged-in Student
app.get(
  '/student/applications',
  verifyToken,
  verifyStudent,
  async (req: AuthRequest, res: Response) => {
    try {
      const studentEmail = req.user?.email;

      if (!studentEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const applications = await getDB()
        .collection('applications')
        .find({ studentEmail })
        .sort({ appliedAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Your applications fetched successfully',
        data: applications,
      });
    } catch (error) {
      console.error('Failed to fetch student applications:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to fetch your applications',
      });
    }
  },
);

// Cancel Pending Application (Student Only)
app.delete(
  '/student/applications/:id',
  verifyToken,
  verifyStudent,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const studentEmail = req.user?.email;

      if (!studentEmail || !id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid request',
        });
        return;
      }

      const result = await getDB()
        .collection('applications')
        .deleteOne({
          _id: new ObjectId(id),
          studentEmail,
          status: 'pending',
        });

      if (!result.deletedCount) {
        res.status(404).json({
          success: false,
          message: 'Pending application not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: 'Application cancelled successfully',
      });
    } catch (error) {
      console.error('Failed to cancel application:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to cancel application',
      });
    }
  },
);

// Get Applications for Logged-in Tutor
app.get(
  '/tutor/applicants',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const tutorEmail = req.user?.email;

      if (!tutorEmail) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const applications = await getDB()
        .collection('applications')
        .find({ tutorEmail })
        .sort({ appliedAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Applicants fetched successfully',
        data: applications,
      });
    } catch (error) {
      console.error('Failed to fetch applicants:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to fetch applicants',
      });
    }
  },
);

// Update Applicant Status (Tutor Only)
app.patch(
  '/tutor/applicants/:id',
  verifyToken,
  verifyTutor,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const tutorEmail = req.user?.email;
      const { status } = req.body;

      if (!tutorEmail || !id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid request',
        });
        return;
      }

      if (!['accepted', 'rejected'].includes(status)) {
        res.status(400).json({
          success: false,
          message: 'Invalid application status',
        });
        return;
      }

      const result = await getDB()
        .collection('applications')
        .updateOne(
          {
            _id: new ObjectId(id),
            tutorEmail,
          },
          {
            $set: { status },
          },
        );

      if (!result.matchedCount) {
        res.status(404).json({
          success: false,
          message: 'Application not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: `Application ${status} successfully`,
      });
    } catch (error) {
      console.error('Failed to update application status:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to update application status',
      });
    }
  },
);

// ========================= USER PROFILE API =========================

// Get Logged-in User Profile
app.get('/users/me', verifyToken, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();

    const user = await db.collection('users').findOne(
      { email: req.user!.email },
      {
        projection: {
          name: 1,
          email: 1,
          role: 1,
          plan: 1,
          phone: 1,
          bio: 1,
          image: 1,
        },
      },
    );

    if (!user) {
      res.status(404).json({
        success: false,
        message: 'User not found',
      });
      return;
    }

    res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    console.error('Failed to fetch profile:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to fetch profile',
    });
  }
});

// ========================= ADMIN APIs =========================

// Get Admin Dashboard Statistics
app.get(
  '/admin/dashboard/stats',
  verifyToken,
  verifyAdmin,
  async (_req: AuthRequest, res: Response) => {
    try {
      const db = getDB();

      const [
        totalUsers,
        totalTutors,
        pendingTuitions,
        approvedTuitions,
        revenueResult,
      ] = await Promise.all([
        db.collection('users').countDocuments({}),
        db.collection('users').countDocuments({ role: 'tutor' }),
        db.collection('tuitions').countDocuments({ approvalStatus: 'pending' }),
        db
          .collection('tuitions')
          .countDocuments({ approvalStatus: 'approved' }),
        db
          .collection('payments')
          .aggregate([
            { $match: { paymentStatus: 'paid' } },
            { $group: { _id: null, totalRevenue: { $sum: '$amount' } } },
          ])
          .toArray(),
      ]);

      res.status(200).json({
        success: true,
        message: 'Admin statistics fetched successfully',
        data: {
          totalUsers,
          totalTutors,
          pendingTuitions,
          approvedTuitions,
          totalRevenue: revenueResult[0]?.totalRevenue || 0,
        },
      });
    } catch (error) {
      console.error('Failed to fetch admin statistics:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch admin statistics',
      });
    }
  },
);

// Get All Users (Admin Only)
app.get(
  '/admin/users',
  verifyToken,
  verifyAdmin,
  async (_req: AuthRequest, res: Response) => {
    try {
      const users = await getDB()
        .collection('users')
        .find(
          {},
          {
            projection: {
              name: 1,
              email: 1,
              image: 1,
              role: 1,
              phone: 1,
              bio: 1,
              plan: 1,
              createdAt: 1,
            },
          },
        )
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Users fetched successfully',
        data: users,
      });
    } catch (error) {
      console.error('Failed to fetch users:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch users',
      });
    }
  },
);

// Update a User's Role (Admin Only)
app.patch(
  '/admin/users/:id/role',
  verifyToken,
  verifyAdmin,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const { role } = req.body;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid user ID',
        });
        return;
      }

      if (!['student', 'tutor', 'admin'].includes(role)) {
        res.status(400).json({
          success: false,
          message: 'Role must be student, tutor, or admin',
        });
        return;
      }

      const result = await getDB()
        .collection('users')
        .updateOne({ _id: new ObjectId(id) }, { $set: { role } });

      if (!result.matchedCount) {
        res.status(404).json({
          success: false,
          message: 'User not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: 'User role updated successfully',
      });
    } catch (error) {
      console.error('Failed to update user role:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to update user role',
      });
    }
  },
);

// Get All Tuition Posts for Admin Review
app.get(
  '/admin/tuitions',
  verifyToken,
  verifyAdmin,
  async (_req: AuthRequest, res: Response) => {
    try {
      const tuitions = await getDB()
        .collection('tuitions')
        .find({})
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Admin tuitions fetched successfully',
        data: tuitions,
      });
    } catch (error) {
      console.error('Failed to fetch admin tuitions:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch tuitions',
      });
    }
  },
);

// Approve or Reject a Tuition (Admin Only)
app.patch(
  '/admin/tuitions/:id/status',
  verifyToken,
  verifyAdmin,
  async (req: AuthRequest, res: Response) => {
    try {
      const paramId = req.params.id;
      const id = Array.isArray(paramId) ? paramId[0] : paramId;
      const { approvalStatus } = req.body;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: 'Invalid tuition ID',
        });
        return;
      }

      if (!['approved', 'rejected'].includes(approvalStatus)) {
        res.status(400).json({
          success: false,
          message: 'Approval status must be approved or rejected',
        });
        return;
      }

      const result = await getDB()
        .collection('tuitions')
        .updateOne({ _id: new ObjectId(id) }, { $set: { approvalStatus } });

      if (!result.matchedCount) {
        res.status(404).json({
          success: false,
          message: 'Tuition not found',
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: `Tuition ${approvalStatus} successfully`,
      });
    } catch (error) {
      console.error('Failed to update tuition approval:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to update tuition approval',
      });
    }
  },
);

// Get All Stripe Transactions (Admin Only)
app.get(
  '/admin/transactions',
  verifyToken,
  verifyAdmin,
  async (_req: AuthRequest, res: Response) => {
    try {
      const transactions = await getDB()
        .collection('payments')
        .find({})
        .sort({ paidAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        message: 'Transactions fetched successfully',
        data: transactions,
      });
    } catch (error) {
      console.error('Failed to fetch transactions:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch transactions',
      });
    }
  },
);

// Update Own User Profile
app.patch('/users/me', verifyToken, async (req: AuthRequest, res: Response) => {
  try {
    const { name, phone, bio, image } = req.body;

    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({
        success: false,
        message: 'Name is required',
      });
      return;
    }

    if (name.trim().length > 100) {
      res.status(400).json({
        success: false,
        message: 'Name cannot exceed 100 characters',
      });
      return;
    }

    if (
      phone !== undefined &&
      (typeof phone !== 'string' || phone.length > 30)
    ) {
      res.status(400).json({
        success: false,
        message: 'Invalid phone number',
      });
      return;
    }

    if (bio !== undefined && (typeof bio !== 'string' || bio.length > 500)) {
      res.status(400).json({
        success: false,
        message: 'Bio cannot exceed 500 characters',
      });
      return;
    }

    if (image !== undefined) {
      if (typeof image !== 'string' || image.length > 2048) {
        res.status(400).json({
          success: false,
          message: 'Invalid profile image URL',
        });
        return;
      }

      if (image.trim()) {
        try {
          const imageUrl = new URL(image);

          if (!['http:', 'https:'].includes(imageUrl.protocol)) {
            throw new Error('Invalid protocol');
          }
        } catch {
          res.status(400).json({
            success: false,
            message: 'Please provide a valid image URL',
          });
          return;
        }
      }
    }

    const updateData: Record<string, string | Date> = {
      name: name.trim(),
      updatedAt: new Date(),
    };

    if (phone !== undefined) updateData.phone = phone.trim();
    if (bio !== undefined) updateData.bio = bio.trim();
    if (image !== undefined) updateData.image = image.trim();

    const result = await getDB()
      .collection('users')
      .updateOne({ email: req.user!.email }, { $set: updateData });

    if (!result.matchedCount) {
      res.status(404).json({
        success: false,
        message: 'User not found',
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
    });
  } catch (error) {
    console.error('Failed to update profile:', error);

    res.status(500).json({
      success: false,
      message: 'Failed to update profile',
    });
  }
});

// Start Server
const startServer = async () => {
  try {
    await connectDB();

    app.listen(PORT, () => {
      console.log(`MentorLagbe Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error('Server startup failed:', error);
  }
};

startServer();
