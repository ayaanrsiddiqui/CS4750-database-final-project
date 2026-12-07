const path = require('path');
const fs = require('fs');
require('dotenv').config({path: path.join(__dirname,'.env')});
const express = require('express');
const db = require('./config/db');
const api = require('./api');
const app = express();
const distDir = path.join(__dirname,'public');
app.use(express.json({limit:'100kb'}));
app.get('/api/health', async (req,res) => {
    try { await db.query('SELECT 1'); res.json({status:'success',database:'connected'}); }
    catch (err) { console.error('Database health:',err.code); res.status(500).json({status:'error',database:'disconnected'}); }
});
app.use('/api',api);
app.use('/api',(req,res)=>res.status(404).json({message:'Endpoint not found'}));
if(fs.existsSync(path.join(distDir,'index.html'))){
    app.use(express.static(distDir));
    app.use((req,res,next)=>req.method==='GET' && !path.extname(req.path) ? res.sendFile(path.join(distDir,'index.html')) : next());
} else {
    console.warn('backend/public not found: serving the API only. Run `npm run build` in frontend/ to serve the app.');
}
app.use((req,res)=>res.status(404).json({message:'Not found'}));
app.use((err,req,res,next)=>{
    if(res.headersSent) return next(err);
    if(err.status===400||err.status===413) return res.status(err.status).json({message:'Invalid request body'});
    console.error('Server error:',err.code||err.message);
    res.status(500).json({message:'Internal server error'});
});
if(require.main===module){
    if(!process.env.JWT_SECRET || process.env.JWT_SECRET.length<32) throw new Error('Set JWT_SECRET to a random secret of at least 32 characters');
    app.listen(process.env.PORT||3000,()=>console.log('Server running on port '+(process.env.PORT||3000)));
}
module.exports=app;
