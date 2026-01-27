const AWSXRay = require('aws-xray-sdk-core');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { randomUUID } = require('crypto');

const dynamoClient = AWSXRay.captureAWSv3Client(new DynamoDBClient({
    maxAttempts: 1,
    requestHandler: {
        requestTimeout: 1000
    }
}));

const docClient = DynamoDBDocumentClient.from(dynamoClient, {
    marshallOptions: { removeUndefinedValues: true }
});

const s3 = AWSXRay.captureAWSv3Client(new S3Client({
    maxAttempts: 1,
    requestHandler: {
        requestTimeout: 1000
    }
}));

exports.putItemHandler = async (event, context) => {
    let response;
    try {
        if (event.httpMethod !== 'POST') {
            throw new Error(`PutItem only accept POST method, you tried: ${event.httpMethod}`);
        }

        // Add artificial latency if enabled
        if (process.env.INJECT_LATENCY === 'true') {
            const latencyAmount = parseInt(process.env.LATENCY_AMOUNT || '800', 10);
            console.log(`Injecting ${latencyAmount}ms latency`);
            await new Promise(resolve => setTimeout(resolve, latencyAmount));
        }

        const result = await putItem(event);

        response = {
            statusCode: 200,
            headers: {
                'Access-Control-Allow-Origin': '*'
            },
            body: JSON.stringify(result)
        };
    } catch (err) {
        console.error('Error in putItemHandler:', err);
        
        // Explicitly log specific errors
        if (err.name === 'ProvisionedThroughputExceededException') {
            console.error('DynamoDB Throttling Error detected in putItemHandler');
        } else if (err.name && err.name.startsWith('Access')) {
            console.error('S3 Access Error detected in putItemHandler:', err.name);
        }
        
        response = {
            statusCode: 500,
            headers: {
                'Access-Control-Allow-Origin': '*'
            },
            body: JSON.stringify({
                message: err.message || 'Internal server error',
                errorType: err.name || 'Error',
                stackTrace: err.stack || ''
            })
        };
    }
    return response;
};

const putItem = async (event) => {
    try {
        const body = JSON.parse(event.body);
        const id = body.id || randomUUID();
        const name = body.name;
        const content = body.content || `Default content for ${name}`;
        
        const s3Key = `items/${id}.json`;
        
        console.log(`Uploading content to S3 bucket: ${process.env.CONTENT_BUCKET}, key: ${s3Key}`);
        
        try {
            await s3.send(new PutObjectCommand({
                Bucket: process.env.CONTENT_BUCKET,
                Key: s3Key,
                Body: JSON.stringify({
                    id: id,
                    name: name,
                    content: content,
                    timestamp: new Date().toISOString()
                }),
                ContentType: 'application/json'
            }));
            console.log('Successfully uploaded content to S3');
        } catch (s3Error) {
            console.error('Error uploading to S3:', s3Error);
            
            if (s3Error.name === 'AccessDenied' || s3Error.name === 'AccessControlListNotSupported') {
                console.error('S3 Access Error detected. This may be due to the SIMULATE_S3_ACCESS_ERRORS setting.');
                
                if (process.env.SIMULATE_S3_ACCESS_ERRORS === 'true') {
                    throw s3Error;
                }
            } else {
                console.error('Non-access S3 error occurred, continuing with DynamoDB operation');
            }
        }
        
        console.log('Saving item to DynamoDB');
        await docClient.send(new PutCommand({
            TableName: process.env.SAMPLE_TABLE,
            Item: { 
                id: id, 
                name: name,
                s3Key: s3Key,
                createdAt: new Date().toISOString(),
            }
        }));
        console.log('Successfully saved item to DynamoDB');
        
        return {
            id: id,
            name: name,
            s3Key: s3Key,
            success: true
        };
    } catch (err) {
        console.error('Error in putItem:', err);
        
        if (err.name === 'ProvisionedThroughputExceededException') {
            console.error('DynamoDB Throttling Error detected in putItem');
        }
        
        throw err;
    }
};
