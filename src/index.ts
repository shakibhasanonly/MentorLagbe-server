import 'dotenv/config';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { ObjectId } from 'mongodb';
import Stripe from 'stripe';

import { connectDB, getDB } from './config/db';
import { stripe } from './config/stripe';
import {
  AuthRequest,
  verifyToken,
  verifyStudent,
  verifyTutor,
  verifyAdmin,
} from './middlewares/auth';

const app = express();
const PORT = process.env.PORT || 5000;

// Stripe Webhook
app.post(
  '/payments/webhook',
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response): Promise<void> => {
    const signature = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      res.status(400).json({
        success: false,
        message: 'Stripe webhook configuration is missing',
      });
      return;
    }

    try {
      const event = stripe.webhooks.constructEvent(
        req.body,
        signature,
        webhookSecret,
      );

      if (event.type === 'checkout.session.completed') {
        const session = event.data.object as Stripe.Checkout.Session;

        if (
          session.mode === 'subscription' &&
          ['paid', 'no_payment_required'].includes(session.payment_status)
        ) {
          const userEmail =
            session.metadata?.userEmail || session.customer_details?.email;

          if (userEmail) {
            const db = getDB();
            const usersCollection = db.collection('users');
            const paymentsCollection = db.collection('payments');

            const user = await usersCollection.findOne({
              email: userEmail,
            });

            if (user) {
              await usersCollection.updateOne(
                { email: userEmail },
                {
                  $set: {
                    plan: 'pro',
                    stripeCustomerId: session.customer?.toString(),
                    stripeSubscriptionId: session.subscription?.toString(),
                    planUpdatedAt: new Date(),
                  },
                },
              );

              const existingPayment = await paymentsCollection.findOne({
                stripeSessionId: session.id,
              });

              if (!existingPayment) {
                await paymentsCollection.insertOne({
                  userEmail,
                  userName: user.name,
                  userRole: user.role,
                  planName: session.metadata?.planName || `${user.role} Pro`,
                  amount: (session.amount_total || 0) / 100,
                  currency: (session.currency || 'usd').toUpperCase(),
                  transactionId: session.subscription?.toString() || session.id,
                  stripeSessionId: session.id,
                  paymentStatus: 'paid',
                  paidAt: new Date(),
                });
              }
            }
          }
        }
      }

      res.status(200).json({ received: true });
    } catch (error) {
      console.error('Stripe webhook error:', error);

      res.status(400).json({
        success: false,
        message: 'Webhook signature verification failed',
      });
    }
  },
);

app.use(cors());
app.use(express.json());

// Create Stripe Subscription Checkout Session
app.post(
  '/payments/create-checkout-session',
  verifyToken,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const email = req.user?.email;

      if (!email) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      const db = getDB();
      const users = db.collection('users');
      const user = await users.findOne({ email });

      if (!user) {
        res.status(404).json({
          success: false,
          message: 'User not found',
        });
        return;
      }

      if (!['student', 'tutor'].includes(user.role)) {
        res.status(403).json({
          success: false,
          message: 'Only students and tutors can upgrade to Pro',
        });
        return;
      }

      if (user.plan === 'pro') {
        res.status(400).json({
          success: false,
          message: 'You already have a Pro plan',
        });
        return;
      }

      const priceId =
        user.role === 'student'
          ? process.env.STRIPE_STUDENT_PRICE_ID
          : process.env.STRIPE_TUTOR_PRICE_ID;

      if (!priceId) {
        res.status(500).json({
          success: false,
          message: 'Stripe price configuration is missing',
        });
        return;
      }

      const clientUrl = process.env.CLIENT_URL || 'http://localhost:3000';

      const planName = user.role === 'student' ? 'Student Pro' : 'Tutor Pro';

      const checkoutSession = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],
        customer_email: email,
        client_reference_id: user._id.toString(),
        metadata: {
          userEmail: email,
          userRole: user.role,
          planName,
        },
        subscription_data: {
          metadata: {
            userEmail: email,
            userRole: user.role,
            planName,
          },
        },
        success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${clientUrl}/payment/cancel`,
      });

      res.status(200).json({
        success: true,
        message: 'Checkout session created successfully',
        url: checkoutSession.url,
      });
    } catch (error) {
      console.error('Failed to create Stripe checkout session:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to create checkout session',
      });
    }
  },
);

// Verify Stripe Subscription Payment
app.get(
  '/payments/verify-session',
  verifyToken,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const email = req.user?.email;
      const sessionId = String(req.query.session_id || '');

      if (!email) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized user',
        });
        return;
      }

      if (!sessionId) {
        res.status(400).json({
          success: false,
          message: 'Stripe session ID is required',
        });
        return;
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);

      if (session.metadata?.userEmail !== email) {
        res.status(403).json({
          success: false,
          message: 'This payment session does not belong to you',
        });
        return;
      }

      if (
        session.mode !== 'subscription' ||
        !['paid', 'no_payment_required'].includes(session.payment_status)
      ) {
        res.status(400).json({
          success: false,
          paid: false,
          message: 'Payment is not completed',
        });
        return;
      }

      res.status(200).json({
        success: true,
        paid: true,
        planName: session.metadata?.planName || 'Pro',
        message: 'Payment verified successfully',
      });
    } catch (error) {
      console.error('Payment verification failed:', error);

      res.status(500).json({
        success: false,
        message: 'Failed to verify payment',
      });
    }
  },
);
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

// Get Approved and Active Tuitions with Search, Filters and Pagination
app.get('/tuitions', async (req: Request, res: Response) => {
  try {
    const search = String(req.query.search || '').trim();
    const subject = String(req.query.subject || '').trim();
    const classLevel = String(req.query.classLevel || '').trim();
    const mode = String(req.query.mode || '').trim();

    const requestedPage = Number(req.query.page) || 1;
    const requestedLimit = Number(req.query.limit) || 6;

    const page = Math.max(1, Math.floor(requestedPage));
    const limit = Math.min(50, Math.max(1, Math.floor(requestedLimit)));
    const skip = (page - 1) * limit;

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

    if (classLevel) {
      const classRanges: Record<string, string[]> = {
        'Class 1-5': ['Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5'],
        'Class 6-8': ['Class 6', 'Class 7', 'Class 8'],
        'Class 9-10': ['Class 9', 'Class 10'],
      };

      if (classRanges[classLevel]) {
        filters.classLevel = { $in: classRanges[classLevel] };
      } else {
        filters.classLevel = classLevel;
      }
    }

    if (mode) filters.mode = mode;

    const collection = getDB().collection('tuitions');

    const totalTuitions = await collection.countDocuments(filters);
    const totalPages = Math.ceil(totalTuitions / limit);

    const tuitions = await collection
      .find(filters)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray();

    res.status(200).json({
      success: true,
      message: 'Tuitions fetched successfully',
      data: tuitions,
      pagination: {
        currentPage: page,
        totalPages,
        totalTuitions,
        limit,
      },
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

      const validModes = ['Online', 'Offline'];
      const requiresLocation = mode === 'Offline';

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
      const validModes = ['Online', 'Offline'];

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
      const requiresLocation = effectiveMode === 'Offline';

      const location =
        updates.location !== undefined
          ? updates.location
          : existingTuition.location;

      if (requiresLocation) {
        if (typeof location !== 'string' || !location.trim()) {
          res.status(400).json({
            success: false,
            message: 'Location is required for Offline mode',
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
        tutorName: tuition.tutorName || 'Tutor',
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
