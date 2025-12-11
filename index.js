// Complete Updated Backend: server.js
// This is the full integrated server.js file. Replace your existing server.js with this.
// Place it in your backend root directory (e.g., backend/server.js).
// Ensure your .env file has all required vars: MONGODB_URI, STRIPE_SECRET_KEY, FB_SERVICE_KEY, CLIENT_DOMAIN, PORT.

require('dotenv').config()
const express = require('express')
const cors = require('cors')
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb')
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY)
const admin = require('firebase-admin')
const port = process.env.PORT || 3000
const decoded = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString(
  'utf-8'
)
const serviceAccount = JSON.parse(decoded)
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
})

const app = express()
// middleware
app.use(
  cors({
    origin: [process.env.CLIENT_DOMAIN],
    credentials: true,
    optionSuccessStatus: 200,
  })
)
app.use(express.json())

// jwt middlewares
const verifyJWT = async (req, res, next) => {
  const token = req?.headers?.authorization?.split(' ')[1]
  // console.log(token)
  if (!token) return res.status(401).send({ message: 'Unauthorized Access!' })
  try {
    const decoded = await admin.auth().verifyIdToken(token)
    req.tokenEmail = decoded.email
    // console.log(decoded)
    next()
  } catch (err) {
    console.log(err)
    return res.status(401).send({ message: 'Unauthorized Access!', err })
  }
}

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(process.env.MONGODB_URI, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
})
async function run() {
  try {
    const db = client.db('plantsDB')
    const plantsCollection = db.collection('plants')
    const ordersCollection = db.collection('orders')
    const usersCollection = db.collection('users')
    const sellerRequestsCollection = db.collection('sellerRequests')

    // role middlewares
    const verifyADMIN = async (req, res, next) => {
      const email = req.tokenEmail
      const user = await usersCollection.findOne({ email })
      if (user?.role !== 'admin')
        return res
          .status(403)
          .send({ message: 'Admin only Actions!', role: user?.role })

      next()
    }
    const verifySELLER = async (req, res, next) => {
      const email = req.tokenEmail
      const user = await usersCollection.findOne({ email })
      if (user?.role !== 'seller')
        return res
          .status(403)
          .send({ message: 'Seller only Actions!', role: user?.role })

      next()
    }

    // Save a plant data in db
    app.post('/plants', verifyJWT, verifySELLER, async (req, res) => {
      const plantData = req.body
      console.log(plantData)
      const result = await plantsCollection.insertOne(plantData)
      res.send(result)
    })

    // Update a plant data in db
    app.patch('/plants/:id', verifyJWT, verifySELLER, async (req, res) => {
      const id = req.params.id
      const updatedData = req.body
      const plant = await plantsCollection.findOne({ _id: new ObjectId(id) })

      if (!plant) {
        return res.status(404).send({ message: 'Plant not found!' })
      }

      if (plant.seller.email !== req.tokenEmail) {
        return res.status(403).send({ message: 'You can only update your own plants!' })
      }

      const result = await plantsCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: updatedData }
      )
      res.send(result)
    })

    // Delete a plant data from db
    app.delete('/plants/:id', verifyJWT, verifySELLER, async (req, res) => {
      const id = req.params.id
      const plant = await plantsCollection.findOne({ _id: new ObjectId(id) })

      if (!plant) {
        return res.status(404).send({ message: 'Plant not found!' })
      }

      if (plant.seller.email !== req.tokenEmail) {
        return res.status(403).send({ message: 'You can only delete your own plants!' })
      }

      const result = await plantsCollection.deleteOne({ _id: new ObjectId(id) })
      res.send(result)
    })

    // get all plants from db
    app.get('/plants', async (req, res) => {
      const result = await plantsCollection.find().toArray()
      res.send(result)
    })

    // get all plants from db
    app.get('/plants/:id', async (req, res) => {
      const id = req.params.id
      const result = await plantsCollection.findOne({ _id: new ObjectId(id) })
      res.send(result)
    })

    // Payment endpoints
    app.post('/create-checkout-session', async (req, res) => {
      const paymentInfo = req.body
      console.log(paymentInfo)
      const session = await stripe.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: paymentInfo?.name,
                description: paymentInfo?.description,
                images: [paymentInfo.image],
              },
              unit_amount: paymentInfo?.price * 100,
            },
            quantity: paymentInfo?.quantity,
          },
        ],
        customer_email: paymentInfo?.customer?.email,
        mode: 'payment',
        metadata: {
          plantId: paymentInfo?.plantId,
          customer: paymentInfo?.customer.email,
        },
        success_url: `${process.env.CLIENT_DOMAIN}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.CLIENT_DOMAIN}/plant/${paymentInfo?.plantId}`,
      })
      res.send({ url: session.url })
    })

    app.post('/payment-success', async (req, res) => {
      const { sessionId } = req.body
      const session = await stripe.checkout.sessions.retrieve(sessionId)
      const plant = await plantsCollection.findOne({
        _id: new ObjectId(session.metadata.plantId),
      })
      const order = await ordersCollection.findOne({
        transactionId: session.payment_intent,
      })

      if (session.status === 'complete' && plant && !order) {
        // save order data in db
        const orderInfo = {
          plantId: session.metadata.plantId,
          transactionId: session.payment_intent,
          customer: session.metadata.customer,
          status: 'pending',
          seller: plant.seller,
          name: plant.name,
          category: plant.category,
          quantity: 1,
          price: session.amount_total / 100,
          image: plant?.image,
        }
        const result = await ordersCollection.insertOne(orderInfo)
        // update plant quantity
        await plantsCollection.updateOne(
          {
            _id: new ObjectId(session.metadata.plantId),
          },
          { $inc: { quantity: -1 } }
        )

        return res.send({
          transactionId: session.payment_intent,
          orderId: result.insertedId,
        })
      }
      res.send({
        transactionId: session.payment_intent,
        orderId: order._id,
      })
    })

    // get all orders for a customer by email
    app.get('/my-orders', verifyJWT, async (req, res) => {
      const result = await ordersCollection
        .find({ customer: req.tokenEmail })
        .toArray()
      res.send(result)
    })

    // get all orders for a seller by email
    app.get(
      '/manage-orders/:email',
      verifyJWT,
      verifySELLER,
      async (req, res) => {
        const email = req.params.email

        const result = await ordersCollection
          .find({ 'seller.email': email })
          .toArray()
        res.send(result)
      }
    )

    // get all plants for a seller by email
    app.get(
      '/my-inventory/:email',
      verifyJWT,
      verifySELLER,
      async (req, res) => {
        const email = req.params.email

        const result = await plantsCollection
          .find({ 'seller.email': email })
          .toArray()
        res.send(result)
      }
    )

    // Update order status (for customer cancel, seller status update, etc.)
    app.patch('/orders/:id', verifyJWT, async (req, res) => {
      const id = req.params.id
      const { status } = req.body

      // Fetch order
      const order = await ordersCollection.findOne({ _id: new ObjectId(id) })
      if (!order) {
        return res.status(404).send({ message: 'Order not found!' })
      }

      // General: Prevent invalid status changes
      const validStatuses = ['Pending', 'In Progress', 'Delivered', 'canceled']
      if (!validStatuses.includes(status)) {
        return res.status(400).send({ message: 'Invalid status!' })
      }

      // Customer can only cancel their own orders (if pending/in progress)
      if (status === 'canceled' && req.tokenEmail !== order.customer) {
        // But allow seller to cancel too
        if (req.tokenEmail !== order.seller.email) {
          return res.status(403).send({ message: 'Only customer or seller can cancel this order!' })
        }
      }

      // Seller can only update status to In Progress/Delivered (not cancel, but we allow above)
      if ((status === 'In Progress' || status === 'Delivered') && req.tokenEmail !== order.seller.email) {
        return res.status(403).send({ message: 'Only the seller can update order status!' })
      }

      // Prevent changing if already final (e.g., can't cancel delivered)
      if (order.status === 'Delivered' && status === 'canceled') {
        return res.status(400).send({ message: 'Cannot cancel a delivered order!' })
      }

      const result = await ordersCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { status } }
      )

      if (result.modifiedCount > 0) {
        res.send({ message: 'Order status updated successfully!' })
      } else {
        res.status(400).send({ message: 'Failed to update order status!' })
      }
    })

    // Admin Stats
    app.get('/admin/revenue', verifyJWT, verifyADMIN, async (req, res) => {
      const completedOrders = await ordersCollection.find({ status: { $in: ['Delivered'] } }).toArray()
      const revenue = completedOrders.reduce((sum, order) => sum + order.price, 0)
      res.send({ revenue })
    })

    app.get('/admin/orders', verifyJWT, verifyADMIN, async (req, res) => {
      const count = await ordersCollection.countDocuments()
      res.send({ orders: count })
    })

    app.get('/admin/plants', verifyJWT, verifyADMIN, async (req, res) => {
      const count = await plantsCollection.countDocuments()
      res.send({ plants: count })
    })

    app.get('/admin/users', verifyJWT, verifyADMIN, async (req, res) => {
      const count = await usersCollection.countDocuments()
      res.send({ users: count })
    })

    // Seller Stats
    app.get('/seller/revenue/:email', verifyJWT, verifySELLER, async (req, res) => {
      const email = req.params.email
      const completedOrders = await ordersCollection.find({ 'seller.email': email, status: 'Delivered' }).toArray()
      const revenue = completedOrders.reduce((sum, order) => sum + order.price, 0)
      res.send({ revenue })
    })

    app.get('/seller/orders/:email', verifyJWT, verifySELLER, async (req, res) => {
      const email = req.params.email
      const count = await ordersCollection.countDocuments({ 'seller.email': email })
      res.send({ orders: count })
    })

    app.get('/seller/plants/:email', verifyJWT, verifySELLER, async (req, res) => {
      const email = req.params.email
      const count = await plantsCollection.countDocuments({ 'seller.email': email })
      res.send({ plants: count })
    })

    // Customer Stats
    app.get('/customer/revenue/:email', verifyJWT, async (req, res) => {
      const email = req.params.email
      const completedOrders = await ordersCollection.find({ customer: email, status: 'Delivered' }).toArray()
      const revenue = completedOrders.reduce((sum, order) => sum + order.price, 0)
      res.send({ revenue })
    })

    app.get('/customer/orders/:email', verifyJWT, async (req, res) => {
      const email = req.params.email
      const count = await ordersCollection.countDocuments({ customer: email })
      res.send({ orders: count })
    })

    // save or update a user in db
    app.post('/user', async (req, res) => {
      const userData = req.body
      userData.created_at = new Date().toISOString()
      userData.last_loggedIn = new Date().toISOString()
      userData.role = 'customer'

      const query = {
        email: userData.email,
      }

      const alreadyExists = await usersCollection.findOne(query)
      console.log('User Already Exists---> ', !!alreadyExists)

      if (alreadyExists) {
        console.log('Updating user info......')
        const result = await usersCollection.updateOne(query, {
          $set: {
            last_loggedIn: new Date().toISOString(),
          },
        })
        return res.send(result)
      }

      console.log('Saving new user info......')
      const result = await usersCollection.insertOne(userData)
      res.send(result)
    })

    // get a user's role
    app.get('/user/role', verifyJWT, async (req, res) => {
      console.log(req.tokenEmail)
      const result = await usersCollection.findOne({ email: req.tokenEmail })
      console.log(result)
      res.send({ role: result?.role })
    })

    // save become-seller request
    app.post('/become-seller', verifyJWT, async (req, res) => {
      const email = req.tokenEmail
      const alreadyExists = await sellerRequestsCollection.findOne({ email })
      if (alreadyExists)
        return res
          .status(409)
          .send({ message: 'Already requested, wait koro.' })

      const result = await sellerRequestsCollection.insertOne({ email })
      res.send(result)
    })

    // get all seller requests for admin
    app.get('/seller-requests', verifyJWT, verifyADMIN, async (req, res) => {
      const result = await sellerRequestsCollection.find().toArray()
      res.send(result)
    })

    // get all users for admin
    app.get('/users', verifyJWT, verifyADMIN, async (req, res) => {
      const adminEmail = req.tokenEmail
      const result = await usersCollection
        .find({ email: { $ne: adminEmail } })
        .toArray()
      res.send(result)
    })

    // update a user's role
    app.patch('/update-role', verifyJWT, verifyADMIN, async (req, res) => {
      const { email, role } = req.body
      const result = await usersCollection.updateOne(
        { email },
        { $set: { role } }
      )
      await sellerRequestsCollection.deleteOne({ email })

      res.send(result)
    })

    // Send a ping to confirm a successful connection
    await client.db('admin').command({ ping: 1 })
    console.log(
      'Pinged your deployment. You successfully connected to MongoDB!'
    )
  } finally {
    // Ensures that the client will close when you finish/error
  }
}
run().catch(console.dir)

app.get('/', (req, res) => {
  res.send('Hello from Server..')
})

app.listen(port, () => {
  console.log(`Server is running on port ${port}`)
})